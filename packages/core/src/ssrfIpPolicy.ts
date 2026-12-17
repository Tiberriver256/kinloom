/**
 * Pure, runtime-agnostic IPv4 and IPv6 literal parsing and reserved-CIDR classification
 * for SSRF URL validation across Cloudflare Workers, Node.js servers, and CLI runtimes.
 *
 * Uses zero Node-only APIs so browser and Cloudflare Workers bundles remain compatible.
 */

export type Ipv4Octets = readonly [number, number, number, number];

export type Ipv6Groups = readonly [number, number, number, number, number, number, number, number];

export interface Ipv6ReservedPolicyOptions {
  /**
   * When `true` (default), classifies all IPv4-compatible (`::/96`) and
   * IPv4-mapped (`::ffff:0:0/96`) addresses as private or reserved.
   * When `false`, unwraps the embedded IPv4 address and classifies it with
   * `isPrivateOrReservedIpv4Octets` while still blocking `::` and `::1`.
   */
  readonly blockAllIpv4Mapped?: boolean;
}

const CANONICAL_DECIMAL_OCTET_RE = /^(?:0|[1-9]\d{0,2})$/;
const HEX_IPV4_PART_RE = /^0[xX][0-9a-fA-F]*$/;
const OCTAL_IPV4_PART_RE = /^0[0-7]+$/;
const DECIMAL_IPV4_PART_RE = /^(?:0|[1-9]\d*)$/;
const IPV6_HEX_GROUP_RE = /^[0-9a-f]{1,4}$/;

/**
 * Strict RFC 4291 canonical dotted-quad IPv4 parser (no leading zeros, hex, or shorthand).
 * Used for embedded IPv4 tails inside IPv6 literals so octal smuggling fails closed.
 */
function parseCanonicalIpv4Octets(host: string): Ipv4Octets | null {
  const parts = host.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const tuple: [number, number, number, number] = [0, 0, 0, 0];
  for (const [i, part] of parts.entries()) {
    if (!CANONICAL_DECIMAL_OCTET_RE.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (n > 255) {
      return null;
    }
    tuple[i] = n;
  }
  return tuple;
}

function parseWhatwgIpv4Part(part: string): number | null {
  let radix = 10;
  let digits = part;
  if (HEX_IPV4_PART_RE.test(part)) {
    radix = 16;
    digits = part.slice(2);
    if (digits.length === 0) {
      return 0;
    }
  } else if (OCTAL_IPV4_PART_RE.test(part)) {
    radix = 8;
  } else if (!DECIMAL_IPV4_PART_RE.test(part)) {
    return null;
  }
  const value = Number.parseInt(digits, radix);
  if (!Number.isSafeInteger(value) || value > 0xffffffff) {
    return null;
  }
  return value;
}

/**
 * Parses canonical dotted-quad and non-canonical WHATWG / `inet_aton` IPv4 literals
 * (including octal `0177.0.0.1`, hex `0x7f000001`, 32-bit decimal `2130706433`,
 * and shorthand `127.1` / `127.0.1`) into four numeric octets (`0..255`).
 * Returns `null` when the input is not a valid IPv4 literal.
 */
export function parseIpv4Octets(host: string): Ipv4Octets | null {
  if (host.length === 0) {
    return null;
  }
  const normalized = host.length > 1 && host.endsWith('.') ? host.slice(0, -1) : host;
  const parts = normalized.split('.');
  if (parts.length > 4) {
    return null;
  }

  const numbers: number[] = [];
  for (const part of parts) {
    const parsed = parseWhatwgIpv4Part(part);
    if (parsed === null) {
      return null;
    }
    numbers.push(parsed);
  }

  const lastIndex = numbers.length - 1;
  const maxLastExclusive = 256 ** (5 - numbers.length);
  let ipv4 = 0;
  for (const [i, value] of numbers.entries()) {
    if (i < lastIndex) {
      if (value > 255) {
        return null;
      }
      ipv4 += value * 256 ** (3 - i);
    } else {
      if (value >= maxLastExclusive) {
        return null;
      }
      ipv4 += value;
    }
  }
  return [(ipv4 >>> 24) & 0xff, (ipv4 >>> 16) & 0xff, (ipv4 >>> 8) & 0xff, ipv4 & 0xff];
}

/**
 * Returns `true` when the given IPv4 octets fall inside any non-public, loopback,
 * CGNAT, link-local, documentation, benchmarking, multicast, or reserved IPv4 CIDR range
 * (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`,
 * `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.168.0.0/16`, `198.18.0.0/15`,
 * `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4`, and `240.0.0.0/4`).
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
  if (a >= 224) return true; // 224.0.0.0/4 multicast and 240.0.0.0/4 reserved / broadcast
  return false;
}

function parseIpv6GroupList(segment: string, allowEmbeddedIpv4: boolean): number[] | null {
  if (segment === '') {
    return [];
  }
  const items = segment.split(':');
  const out: number[] = [];
  for (const [i, part] of items.entries()) {
    if (allowEmbeddedIpv4 && i === items.length - 1 && part.includes('.')) {
      const octets = parseCanonicalIpv4Octets(part);
      if (!octets) {
        return null;
      }
      out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
    } else {
      if (!IPV6_HEX_GROUP_RE.test(part)) {
        return null;
      }
      out.push(Number.parseInt(part, 16));
    }
  }
  return out;
}

function toIpv6Groups(groups: readonly number[]): Ipv6Groups | null {
  if (groups.length !== 8) {
    return null;
  }
  const tuple: [number, number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0, 0];
  for (const [i, value] of groups.entries()) {
    tuple[i] = value;
  }
  return tuple;
}

/**
 * Expands a bare or bracketed IPv6 literal into eight 16-bit integer groups.
 * Strips matching outer `[...]`, strips non-empty `%zone` suffixes, supports `::`
 * compression and canonical trailing embedded IPv4 quads, and returns `null` on invalid input.
 */
export function expandIpv6(rawIp: string): Ipv6Groups | null {
  let normalized = rawIp.toLowerCase();
  if (normalized.startsWith('[') || normalized.endsWith(']')) {
    if (!normalized.startsWith('[') || !normalized.endsWith(']')) {
      return null;
    }
    normalized = normalized.slice(1, -1);
  }

  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx !== -1) {
    if (zoneIdx === normalized.length - 1) {
      return null;
    }
    normalized = normalized.slice(0, zoneIdx);
  }
  if (normalized.length === 0) {
    return null;
  }

  const doubleColonIdx = normalized.indexOf('::');
  if (doubleColonIdx === -1) {
    const groups = parseIpv6GroupList(normalized, true);
    return groups ? toIpv6Groups(groups) : null;
  }
  if (normalized.indexOf('::', doubleColonIdx + 2) !== -1) {
    return null;
  }

  const left = parseIpv6GroupList(normalized.slice(0, doubleColonIdx), false);
  const right = parseIpv6GroupList(normalized.slice(doubleColonIdx + 2), true);
  if (!left || !right) {
    return null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }
  return toIpv6Groups([...left, ...Array.from({ length: missing }, () => 0), ...right]);
}

/**
 * Returns `true` when an IPv6 literal (bare or bracketed) is unparseable (fail-closed)
 * or falls within a private, loopback, link-local, site-local, multicast, documentation,
 * discard-only, NAT64, 6to4, Teredo, SIIT, or policy-blocked IPv4-mapped range.
 */
export function isPrivateOrReservedIpv6(rawIp: string, options: Ipv6ReservedPolicyOptions = {}): boolean {
  const groups = expandIpv6(rawIp);
  if (!groups) {
    return true;
  }
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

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
    if (options.blockAllIpv4Mapped ?? true) {
      return true;
    }
    return isPrivateOrReservedIpv4Octets([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }

  // SIIT IPv4-translated (::ffff:0:0:0/96)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return true;
  }

  // Discard-only prefix (100::/64, RFC 6666)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) {
    return true;
  }

  // NAT64 well-known (64:ff9b::/96, RFC 6052) and local-use (64:ff9b:1::/48, RFC 8215)
  if (g0 === 0x0064 && g1 === 0xff9b && ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 1)) {
    return true;
  }

  // Teredo tunneling (2001::/32, RFC 4380) and documentation (2001:db8::/32, RFC 3849)
  if (g0 === 0x2001 && (g1 === 0x0000 || g1 === 0x0db8)) {
    return true;
  }

  // 6to4 transition prefix (2002::/16, RFC 3056 / deprecated RFC 7526)
  if (g0 === 0x2002) {
    return true;
  }

  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}
