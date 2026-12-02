import { describe, expect, it } from "vitest"
import { machineDevice, machineModelName, machineShortNames } from "./machine-device"

describe("machineDevice", () => {
  it.each([
    ["qiaoyingjiedeMac-mini.local", "macmini"],
    ["mulinadeMacBook-Air.local", "macbook-air"],
    ["Nicks-MBP", "macbook-pro"],
    ["Anas-MacBook-Pro-2.local", "macbook-pro"],
    ["MacBook-Neo.local", "macbook-neo"],
    ["Nicks-iMac.local", "imac"],
    ["Mac-Studio.local", "macstudio"],
    ["Mac-Pro.local", "macpro"],
    ["iZ6we8iqu6p1lc1225kahkZ", "server"],
    ["ip-10-0-3-7", "server"],
    ["LAPTOP-8F2K1", "laptop"],
    ["DESKTOP-8F2K1", "computer"],
    ["Mac.local", "computer"],
  ])("%s is a %s", (label, device) => expect(machineDevice(label)).toBe(device))
})

describe("machineModelName", () => {
  it.each([
    ["qiaoyingjiedeMac-mini.local", "Mac mini"],
    ["mulinadeMacBook-Air.local", "MacBook Air"],
    ["Nicks-MacBook-Pro-2.local", "MacBook Pro"],
    ["MacBook-Air-de-Juan.local", "MacBook Air"],
    ["mac-mini.local", "Mac mini"],
    ["qiaoyingjiedeiMac.local", "iMac"],
    // Names someone chose stay.
    ["ops-mac-mini.local", "ops-mac-mini"],
    ["Mac-mini-build", "Mac-mini-build"],
    ["office.local", "office"],
  ])("%s reads %s", (label, name) => expect(machineModelName(label)).toBe(name))

  it("tells two of the same model apart by hostname", () => {
    expect(machineShortNames(["adeMac-mini.local", "bdeMac-mini.local", "adeMacBook-Air.local"]))
      .toEqual(["adeMac-mini", "bdeMac-mini", "MacBook Air"])
  })
})
