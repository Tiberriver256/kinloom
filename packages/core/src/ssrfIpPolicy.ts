/**
 * Pure, runtime-agnostic IPv4 and IPv6 parsing and reserved-CIDR classification
 * for SSRF URL validation across Cloudflare Workers, Node.js servers, and CLI runtimes.
 *
 * Uses zero Node-only APIs so browser and Cloudflare Workers bundles remain compatible.
 */

export type Ipv4Octets = readonly [number, number, number, number];

export interface Ipv6ReservedPolicyOptions {
  /**
   * When `true`, unconditionally classifies all IPv4-compatible (`::/96`) and
   * IPv4-mapped (`::ffff:0:0/96`) addresses as private or reserved.
   * When `false`, unwraps the embedded IPv4 address and classifies it with
   * `isPrivateOrReservedIpv4Octets` while still blocking `::` and `::1`.
   */
  readonly blockAllIpv4Mapped: boolean;
  /**
   * When `true`, also blocks NAT64 (`64:ff9b::/96`), 6to4 (`2002::/16`)
   * carrying private or reserved embedded IPv4 octets, and deprecated
   * site-local (`fec0::/10`) ranges.
   */
  readonly blockTransitionAndSiteLocalRanges: boolean;
}

/**
 * Parses a dotted-quad IPv4 literal into its four numeric octets (`0..255`),
 * or returns `null` if the input is not a valid dotted-quad IPv4 literal.
 */
export function parseIpv4Octets(host: string): Ipv4Octets | null {
  const parts = host.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, nums[3] ?? 0];
}

/**
 * Returns `true` when the given IPv4 octets fall inside any of the 13
 * non-public, loopback, link-local, documentation, benchmarking, multicast,
 * or reserved IPv4 CIDR ranges.
 */
export function isPrivateOrReservedIpv4Octets(octets: Ipv4Octets): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved / broadcast
  return false;
}

/**
 * Expands an unbracketed IPv6 literal into eight 16-bit integer groups.
 * Strips `%zone` suffixes, supports `::` compression and trailing embedded
 * dotted-quad IPv4 suffixes, and returns `null` on invalid input.
 */
export function expandIpv6(rawIp: string): number[] | null {
  let normalized = rawIp.toLowerCase();
  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx !== -1) {
    normalized = normalized.slice(0, zoneIdx);
  }
  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseGroupList = (segment: string, allowEmbeddedIpv4: boolean): number[] | null => {
    if (segment === '') {
      return [];
    }
    const items = segment.split(':');
    const out: number[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const part = items[i];
      if (part === undefined) continue;
      if (allowEmbeddedIpv4 && i === items.length - 1 && part.includes('.')) {
        const octets = parseIpv4Octets(part);
        if (!octets) {
          return null;
        }
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) {
          return null;
        }
        out.push(Number.parseInt(part, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseGroupList(doubleColonParts[0] ?? '', true);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroupList(doubleColonParts[0] ?? '', false);
  const right = parseGroupList(doubleColonParts[1] ?? '', true);
  if (!left || !right) {
    return null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

/**
 * Returns `true` when an unbracketed IPv6 literal is unparseable (fail-closed)
 * or falls within a private, loopback, link-local, multicast, documentation,
 * or policy-blocked transition/mapped range.
 */
export function isPrivateOrReservedIpv6(rawIp: string, options: Ipv6ReservedPolicyOptions): boolean {
  const groups = expandIpv6(rawIp);
  if (!groups) {
    return true;
  }
  const g0 = groups[0] ?? 0;
  const g1 = groups[1] ?? 0;
  const g2 = groups[2] ?? 0;
  const g3 = groups[3] ?? 0;
  const g4 = groups[4] ?? 0;
  const g5 = groups[5] ?? 0;
  const g6 = groups[6] ?? 0;
  const g7 = groups[7] ?? 0;

  // Unspecified (::) and loopback (::1) are always blocked
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    (g7 === 0 || g7 === 1)
  ) {
    return true;
  }

  // IPv4-compatible (::/96) and IPv4-mapped (::ffff:0:0/96)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0 || g5 === 0xffff)) {
    if (options.blockAllIpv4Mapped) {
      return true;
    }
    return isPrivateOrReservedIpv4Octets([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }

  if (options.blockTransitionAndSiteLocalRanges) {
    // NAT64 well-known prefix (64:ff9b::/96)
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return true;
    }
    // 6to4 (2002::/16) carrying an embedded IPv4 address
    if (g0 === 0x2002) {
      return isPrivateOrReservedIpv4Octets([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff]);
    }
    // fec0::/10 deprecated site-local
    if ((g0 & 0xffc0) === 0xfec0) {
      return true;
    }
  }

  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32 documentation
  return false;
}
