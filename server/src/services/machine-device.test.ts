import { describe, expect, it } from 'vitest'
import { isMachineDevice } from '@shared/machine-device'
import {
  classifyLinuxDevice,
  classifyWindowsDevice,
  detectLocalMachineDevice,
  macFamilyFromModel,
  macFamilyFromTypeId,
} from './machine-device.js'

describe('macFamilyFromModel', () => {
  it.each([
    ['Macmini9,1', 'macmini'],
    ['MacBookPro18,3', 'macbook-pro'],
    ['MacBookAir10,1', 'macbook-air'],
    ['MacBook10,1', 'macbook'],
    ['iMac21,1', 'imac'],
    ['MacPro7,1', 'macpro'],
    ['Mac16,10', null],
  ])('%s -> %s', (model, expected) => {
    expect(macFamilyFromModel(model)).toBe(expected)
  })
})

describe('macFamilyFromTypeId', () => {
  it.each([
    ['com.apple.macmini-2024', 'macmini'],
    ['com.apple.macstudio', 'macstudio'],
    ['com.apple.macbookpro-14-2021-space-gray', 'macbook-pro'],
    ['com.apple.macbookair-13-2022-silver', 'macbook-air'],
    ['com.apple.macbookneo-silver', 'macbook-neo'],
    ['com.apple.macbook-retina-silver', 'macbook'],
    ['com.apple.imac-2021-silver', 'imac'],
    ['com.apple.macpro-2019', 'macpro'],
    ['public.data', null],
  ])('%s -> %s', (typeId, expected) => {
    expect(macFamilyFromTypeId(typeId)).toBe(expected)
  })
})

describe('classifyLinuxDevice', () => {
  it('classifies containers and cloud headless hosts as server', () => {
    expect(
      classifyLinuxDevice({
        inContainer: true,
        hasBattery: false,
        hasDesktopSession: false,
      }),
    ).toBe('server')
    expect(
      classifyLinuxDevice({
        inContainer: false,
        vendor: 'Amazon EC2',
        productName: 'c7g.xlarge',
        hasBattery: false,
        hasDesktopSession: false,
      }),
    ).toBe('server')
    expect(
      classifyLinuxDevice({
        inContainer: false,
        chassisType: 23,
        hasBattery: false,
        hasDesktopSession: false,
      }),
    ).toBe('server')
  })

  it('classifies Linux laptops and desktops', () => {
    expect(
      classifyLinuxDevice({
        inContainer: false,
        chassisType: 10,
        vendor: 'LENOVO',
        hasBattery: true,
        hasDesktopSession: true,
      }),
    ).toBe('linux-laptop')
    expect(
      classifyLinuxDevice({
        inContainer: false,
        chassisType: 3,
        vendor: 'ASUS',
        hasBattery: false,
        hasDesktopSession: true,
      }),
    ).toBe('linux-desktop')
    expect(
      classifyLinuxDevice({
        inContainer: false,
        chassisType: 3,
        vendor: 'ASUS',
        hasBattery: false,
        hasDesktopSession: false,
      }),
    ).toBe('linux-desktop')
  })
})

describe('classifyWindowsDevice', () => {
  it('distinguishes server, laptop, and desktop', () => {
    expect(classifyWindowsDevice({ productType: 3, chassisTypes: [23], hasBattery: false })).toBe('server')
    expect(classifyWindowsDevice({ productType: 1, chassisTypes: [10], hasBattery: true })).toBe('windows-laptop')
    expect(classifyWindowsDevice({ productType: 1, chassisTypes: [3], hasBattery: false })).toBe('windows-desktop')
  })
})

describe('detectLocalMachineDevice', () => {
  it('returns a valid MachineDevice on the current host', async () => {
    const device = await detectLocalMachineDevice()
    expect(isMachineDevice(device)).toBe(true)
  })
})
