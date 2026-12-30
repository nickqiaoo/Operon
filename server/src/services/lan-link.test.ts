import os, { type NetworkInterfaceInfo } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { isLanInfo, isLanIPv4, lanServiceName } from '@shared/lan'
import { LanLink, lanNetworks, sameLan } from './lan-link.js'

function network(address: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    family: 'IPv4',
    internal,
    netmask: '255.255.255.0',
    cidr: address + '/24',
    mac: '00:00:00:00:00:00',
  }
}

describe('local addresses', () => {
  it('accepts private IPv4 literals and no URLs, alternate representations, public or tunnel addresses', () => {
    expect(['10.0.0.1', '172.16.0.1', '172.31.255.2', '192.168.0.20'].every(isLanIPv4)).toBe(true)
    for (const other of [
      '127.0.0.1',
      '0.0.0.0',
      '100.64.1.1',
      '172.15.0.1',
      '172.32.1.0',
      '8.8.8.8',
      '10.0.0.01',
      '10.0.2.256',
      '10.1.0',
      '192.168.1.20:80',
      '10.0.0.1@host',
      'office.local',
      null,
    ]) {
      expect(isLanIPv4(other)).toBe(false)
    }
    const info = { hosts: ['10.0.0.1'], port: 47422, pin: 'c'.repeat(64) }
    expect(isLanInfo(info)).toBe(true)
    for (const change of [
      { hosts: [] },
      { hosts: ['10.0.0.1', 'example.org'] },
      { port: 22 },
      { port: 65536 },
      { pin: 'invalid' },
    ]) {
      expect(isLanInfo({ ...info, ...change })).toBe(false)
    }
  })

  it('only publishes private interface addresses and accepts the same subnet', () => {
    const addresses = lanNetworks({
      utun4: [network('10.10.0.1')],
      Tailscale: [network('100.120.1.2')],
      bridge100: [network('192.168.64.1')],
      docker0: [network('172.17.0.1')],
      lo: [network('10.0.0.4', true)],
      en1: [network('8.8.8.8'), network('10.0.1.7')],
      'Wi-Fi': [network('192.168.20.10')],
    })
    expect(addresses.map((x) => x.address)).toEqual(['10.0.1.7', '192.168.20.10'])
    expect(sameLan('10.0.1.8', addresses[0])).toBe(true)
    expect(sameLan('10.0.2.8', addresses[0])).toBe(false)
    expect(sameLan('192.168.20.4', addresses[0])).toBe(false)
    expect(sameLan('192.168.20.4', addresses[1])).toBe(true)
    expect(sameLan(undefined, addresses[1])).toBe(false)
    expect(sameLan('10.0.1.127', { address: '10.0.1.128', netmask: '255.255.255.128' })).toBe(false)
  })

  it('uses a stable opaque Bonjour name without publishing the account or node id', () => {
    const id = 'e'.repeat(32)
    expect(lanServiceName(id)).toMatch(/^Operon-[0-9a-f]{24}$/)
    expect(lanServiceName(id)).not.toContain(id)
    expect(lanServiceName(id)).not.toEqual(lanServiceName('d'.repeat(32)))
  })

  it('stays off by default and fails closed without E2EE or a private interface', async () => {
    const kv = new Map<string, unknown>()
    let encrypted = false
    const interfaces = vi.spyOn(os, 'networkInterfaces').mockReturnValue({ en1: [network('192.168.1.9')] })
    const link = new LanLink(
      {
        get: <T>(key: string) => kv.get(key) as T | undefined,
        set: (key, value) => {
          kv.set(key, value)
        },
      },
      () => ({
        selfNodeId: () => 'a'.repeat(32),
        e2eeRequired: () => encrypted,
        localPort: () => 3001,
        localToken: () => undefined,
        delegationTunnelToken: 'test',
        trustedPeer: () => null,
      }),
    )
    try {
      await link.refresh()
      expect(link.status()).toEqual({ enabled: false, addresses: [] })
      expect(interfaces).not.toHaveBeenCalled()
      await link.setEnabled(true)
      expect(link.status()).toMatchObject({
        enabled: true,
        addresses: [],
        error: expect.stringContaining('encryption'),
      })
      expect(link.info).toBeNull()
      encrypted = true
      interfaces.mockReturnValue({})
      await link.refresh()
      expect(link.status().error).toContain('Wi-Fi')
      await link.setEnabled(false)
      expect(link.status()).toEqual({ enabled: false, addresses: [] })
    } finally {
      interfaces.mockRestore()
      link.stop()
    }
  })
})
