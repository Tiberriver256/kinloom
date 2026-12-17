import { describe, expect, it } from 'vitest';
import {
  expandIpv6,
  type Ipv6ReservedPolicyOptions,
  isPrivateOrReservedIpv4Octets,
  isPrivateOrReservedIpv6,
  parseIpv4Octets,
} from './ssrfIpPolicy.js';

const STRICT_IPV6_POLICY: Ipv6ReservedPolicyOptions = {
  blockAllIpv4Mapped: true,
};

const UNWRAP_IPV6_POLICY: Ipv6ReservedPolicyOptions = {
  blockAllIpv4Mapped: false,
};

describe('ssrfIpPolicy', () => {
  describe('parseIpv4Octets', () => {
    it('parses canonical dotted-quad IPv4 literals', () => {
      expect(parseIpv4Octets('0.0.0.0')).toEqual([0, 0, 0, 0]);
      expect(parseIpv4Octets('93.184.216.34')).toEqual([93, 184, 216, 34]);
      expect(parseIpv4Octets('255.255.255.255')).toEqual([255, 255, 255, 255]);
      expect(parseIpv4Octets('127.0.0.1.')).toEqual([127, 0, 0, 1]);
    });

    it('parses non-canonical WHATWG IPv4 encodings (hex, 32-bit decimal, octal, shorthand)', () => {
      expect(parseIpv4Octets('0x7f000001')).toEqual([127, 0, 0, 1]);
      expect(parseIpv4Octets('0X7F000001')).toEqual([127, 0, 0, 1]);
      expect(parseIpv4Octets('0x7f.0.0.1')).toEqual([127, 0, 0, 1]);
      expect(parseIpv4Octets('0x7f.1')).toEqual([127, 0, 0, 1]);
      expect(parseIpv4Octets('0x')).toEqual([0, 0, 0, 0]);
      expect(parseIpv4Octets('2130706433')).toEqual([127, 0, 0, 1]);
      expect(parseIpv4Octets('0')).toEqual([0, 0, 0, 0]);
      expect(parseIpv4Octets('4294967295')).toEqual([255, 255, 255, 255]);
      expect(parseIpv4Octets('0177.0.0.1')).toEqual([127, 0, 0, 1]);
      expect(parseIpv4Octets('012.0.0.1')).toEqual([10, 0, 0, 1]);
      expect(parseIpv4Octets('017700000001')).toEqual([127, 0, 0, 1]);
      expect(parseIpv4Octets('127.1')).toEqual([127, 0, 0, 1]);
      expect(parseIpv4Octets('127.0.1')).toEqual([127, 0, 0, 1]);
      expect(parseIpv4Octets('127.0.0.0001')).toEqual([127, 0, 0, 1]);
      expect(parseIpv4Octets('127.65536')).toEqual([127, 1, 0, 0]);
      expect(parseIpv4Octets('1572395042')).toEqual([93, 184, 216, 34]);
    });

    it('returns null for malformed, overflow, invalid-octal, or domain inputs', () => {
      expect(parseIpv4Octets('')).toBeNull();
      expect(parseIpv4Octets('.')).toBeNull();
      expect(parseIpv4Octets('127.0.0.1..')).toBeNull();
      expect(parseIpv4Octets('.127.0.0.1')).toBeNull();
      expect(parseIpv4Octets('127..1')).toBeNull();
      expect(parseIpv4Octets('127.0.0.1.2')).toBeNull();
      expect(parseIpv4Octets('256.0.0.1')).toBeNull();
      expect(parseIpv4Octets('127.0.0.999')).toBeNull();
      expect(parseIpv4Octets('127.16777216')).toBeNull();
      expect(parseIpv4Octets('4294967296')).toBeNull();
      expect(parseIpv4Octets('0xffffffffffffffff')).toBeNull();
      expect(parseIpv4Octets('08.0.0.1')).toBeNull();
      expect(parseIpv4Octets('09.0.0.1')).toBeNull();
      expect(parseIpv4Octets('127.0.0.-1')).toBeNull();
      expect(parseIpv4Octets('127.0.0.a')).toBeNull();
      expect(parseIpv4Octets('example.com')).toBeNull();
      expect(parseIpv4Octets('0x1.example.com')).toBeNull();
    });
  });

  describe('isPrivateOrReservedIpv4Octets', () => {
    it('blocks all 14 reserved and non-public IPv4 CIDR ranges including non-canonical encodings', () => {
      const reservedIps = [
        '0.0.0.0', // 0.0.0.0/8 unspecified
        '0.255.255.255',
        '10.0.0.0', // 10.0.0.0/8 RFC1918
        '10.255.255.255',
        '012.0.0.1', // octal 10.0.0.1
        '100.64.0.0', // 100.64.0.0/10 CGNAT
        '100.127.255.255',
        '127.0.0.0', // 127.0.0.0/8 loopback
        '127.0.0.1',
        '0x7f000001',
        '2130706433',
        '0177.0.0.1',
        '127.1',
        '169.254.0.0', // 169.254.0.0/16 link-local / metadata
        '169.254.169.254',
        '172.16.0.0', // 172.16.0.0/12 RFC1918
        '172.31.255.255',
        '192.0.0.0', // 192.0.0.0/24 IETF protocol assignments
        '192.0.0.255',
        '192.0.2.0', // 192.0.2.0/24 TEST-NET-1
        '192.0.2.1',
        '192.168.0.0', // 192.168.0.0/16 RFC1918
        '192.168.1.1',
        '198.18.0.0', // 198.18.0.0/15 benchmarking
        '198.19.255.255',
        '198.51.100.0', // 198.51.100.0/24 TEST-NET-2
        '198.51.100.1',
        '203.0.113.0', // 203.0.113.0/24 TEST-NET-3
        '203.0.113.1',
        '224.0.0.1', // 224.0.0.0/4 multicast
        '239.255.255.255',
        '240.0.0.0', // 240.0.0.0/4 reserved
        '255.255.255.255', // broadcast
      ];

      for (const ip of reservedIps) {
        const octets = parseIpv4Octets(ip);
        expect(octets, `expected valid octets for ${ip}`).not.toBeNull();
        if (octets) {
          expect(isPrivateOrReservedIpv4Octets(octets), `expected ${ip} to be blocked`).toBe(true);
        }
      }
    });

    it('allows public IPv4 addresses including range-adjacent boundaries', () => {
      const publicIps = [
        '1.1.1.1',
        '8.8.8.8',
        '9.255.255.255',
        '11.0.0.1',
        '93.184.216.34',
        '100.63.255.255',
        '100.128.0.1',
        '169.253.255.255',
        '169.255.0.1',
        '172.15.255.255',
        '172.32.0.1',
        '192.0.1.1',
        '192.0.3.1',
        '198.17.255.255',
        '198.20.0.1',
        '198.51.101.1',
        '203.0.114.1',
        '223.255.255.255',
      ];

      for (const ip of publicIps) {
        const octets = parseIpv4Octets(ip);
        expect(octets, `expected valid octets for ${ip}`).not.toBeNull();
        if (octets) {
          expect(isPrivateOrReservedIpv4Octets(octets), `expected ${ip} to be allowed`).toBe(false);
        }
      }
    });
  });

  describe('expandIpv6', () => {
    it('expands full, compressed, bracketed, zone-qualified, and embedded-IPv4 IPv6 literals', () => {
      expect(expandIpv6('::')).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
      expect(expandIpv6('::1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
      expect(expandIpv6('[::1]')).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
      expect(expandIpv6('[::ffff:127.0.0.1]')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001]);
      expect(expandIpv6('[::ffff:7f00:1]')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001]);
      expect(expandIpv6('[2606:4700:4700::1111]')).toEqual([0x2606, 0x4700, 0x4700, 0, 0, 0, 0, 0x1111]);
      expect(expandIpv6('fe80::')).toEqual([0xfe80, 0, 0, 0, 0, 0, 0, 0]);
      expect(expandIpv6('FE80::1%eth0')).toEqual([0xfe80, 0, 0, 0, 0, 0, 0, 1]);
      expect(expandIpv6('[fe80::1%25eth0]')).toEqual([0xfe80, 0, 0, 0, 0, 0, 0, 1]);
      expect(expandIpv6('2001:0db8:0000:0000:0000:0000:0000:0001')).toEqual([
        0x2001, 0x0db8, 0, 0, 0, 0, 0, 1,
      ]);
      expect(expandIpv6('::ffff:93.184.216.34')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x5db8, 0xd822]);
      expect(expandIpv6('0:0:0:0:0:ffff:127.0.0.1')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001]);
      expect(expandIpv6('64:ff9b::192.0.2.33')).toEqual([0x0064, 0xff9b, 0, 0, 0, 0, 0xc000, 0x0221]);
    });

    it('returns null for invalid IPv6 strings including octal-smuggled embedded IPv4 and mismatched brackets', () => {
      expect(expandIpv6('')).toBeNull();
      expect(expandIpv6('[]')).toBeNull();
      expect(expandIpv6('[::1')).toBeNull();
      expect(expandIpv6('::1]')).toBeNull();
      expect(expandIpv6('[[::1]]')).toBeNull();
      expect(expandIpv6('%eth0')).toBeNull();
      expect(expandIpv6('fe80::1%')).toBeNull();
      expect(expandIpv6('1::2::3')).toBeNull();
      expect(expandIpv6(':::1')).toBeNull();
      expect(expandIpv6('1:2:3:4:5:6:7')).toBeNull();
      expect(expandIpv6('1:2:3:4:5:6:7:8:9')).toBeNull();
      expect(expandIpv6('1:2:3:4:5:6:7::8')).toBeNull();
      expect(expandIpv6('gggg::1')).toBeNull();
      expect(expandIpv6('12345::1')).toBeNull();
      expect(expandIpv6('::ffff:999.0.0.1')).toBeNull();
      expect(expandIpv6('::ffff:127.0.0')).toBeNull();
      expect(expandIpv6('::ffff:012.0.0.1')).toBeNull();
      expect(expandIpv6('192.168.1.1::1')).toBeNull();
    });
  });

  describe('isPrivateOrReservedIpv6', () => {
    it('defaults to strict mode blocking mapped, compatible, transition, site-local, and core reserved ranges', () => {
      // Unspecified, loopback, mapped, compatible (bare and bracketed)
      expect(isPrivateOrReservedIpv6('::')).toBe(true);
      expect(isPrivateOrReservedIpv6('::1')).toBe(true);
      expect(isPrivateOrReservedIpv6('[::1]')).toBe(true);
      expect(isPrivateOrReservedIpv6('::93.184.216.34')).toBe(true);
      expect(isPrivateOrReservedIpv6('::ffff:93.184.216.34')).toBe(true);
      expect(isPrivateOrReservedIpv6('[::ffff:127.0.0.1]', STRICT_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('[::ffff:7f00:1]', STRICT_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('::ffff:0:127.0.0.1')).toBe(true);

      // Transition, discard, Teredo, 6to4, NAT64, site-local
      expect(isPrivateOrReservedIpv6('100::1')).toBe(true);
      expect(isPrivateOrReservedIpv6('64:ff9b::1')).toBe(true);
      expect(isPrivateOrReservedIpv6('64:ff9b::93.184.216.34')).toBe(true);
      expect(isPrivateOrReservedIpv6('64:ff9b:1::127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIpv6('2001:0000:4136:e378:8000:63bf:3fff:fdd2')).toBe(true);
      expect(isPrivateOrReservedIpv6('2002:7f00:0001::1')).toBe(true);
      expect(isPrivateOrReservedIpv6('2002:5db8:d822::1')).toBe(true);
      expect(isPrivateOrReservedIpv6('fec0::1')).toBe(true);

      // Core reserved ranges, zone ID, and fail-closed invalid input
      expect(isPrivateOrReservedIpv6('fc00::1')).toBe(true);
      expect(isPrivateOrReservedIpv6('fd12:3456:789a::1')).toBe(true);
      expect(isPrivateOrReservedIpv6('fe80::1')).toBe(true);
      expect(isPrivateOrReservedIpv6('fe80::1%eth0')).toBe(true);
      expect(isPrivateOrReservedIpv6('[fe80::1%eth0]')).toBe(true);
      expect(isPrivateOrReservedIpv6('ff02::1')).toBe(true);
      expect(isPrivateOrReservedIpv6('2001:db8::1')).toBe(true);
      expect(isPrivateOrReservedIpv6('not-an-ipv6')).toBe(true);

      // Public global unicast (bare and bracketed)
      expect(isPrivateOrReservedIpv6('2606:4700:4700::1111')).toBe(false);
      expect(isPrivateOrReservedIpv6('[2606:4700:4700::1111]')).toBe(false);
    });

    it('enforces unwrap mode allowing public IPv4-mapped addresses while still blocking private and transition ranges', () => {
      // Always blocked
      expect(isPrivateOrReservedIpv6('::', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('::1', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('[::1]', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('fc00::1', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('fe80::1%eth0', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('ff02::1', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('2001:db8::1', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('64:ff9b::1', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('2002:7f00:0001::1', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('fec0::1', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('::ffff:012.0.0.1', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('not-an-ipv6', UNWRAP_IPV6_POLICY)).toBe(true);

      // Unwrapped IPv4-mapped and IPv4-compatible: private blocked, public allowed
      expect(isPrivateOrReservedIpv6('::ffff:127.0.0.1', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('[::ffff:7f00:1]', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('::ffff:10.0.0.1', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('::127.0.0.1', UNWRAP_IPV6_POLICY)).toBe(true);
      expect(isPrivateOrReservedIpv6('::ffff:93.184.216.34', UNWRAP_IPV6_POLICY)).toBe(false);
      expect(isPrivateOrReservedIpv6('[::ffff:93.184.216.34]', UNWRAP_IPV6_POLICY)).toBe(false);
      expect(isPrivateOrReservedIpv6('::93.184.216.34', UNWRAP_IPV6_POLICY)).toBe(false);

      // Public global unicast
      expect(isPrivateOrReservedIpv6('2606:4700:4700::1111', UNWRAP_IPV6_POLICY)).toBe(false);
      expect(isPrivateOrReservedIpv6('[2606:4700:4700::1111]', UNWRAP_IPV6_POLICY)).toBe(false);
    });
  });
});
