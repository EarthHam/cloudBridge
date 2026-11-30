import fs from "node:fs/promises"
import {describe, expect, it} from "vitest"
import yaml from "js-yaml"

describe("Bluetooth packaging permissions", () => {
	it("includes the hidden engine and declares macOS, MAS and MSIX Bluetooth access", async () => {
		const root = new URL("../../", import.meta.url)
		const config = yaml.load(await fs.readFile(new URL("electron-builder.yml", root), "utf8"))
		expect(config.files).toContain("src/bluetooth-renderer/**/*")
		expect(config.mac.extendInfo.NSBluetoothAlwaysUsageDescription).toBeTruthy()
		const entitlements = await fs.readFile(new URL(config.mas.sign.entitlements, root), "utf8")
		expect(entitlements).toContain("com.apple.security.device.bluetooth")
		const manifest = await fs.readFile(new URL("build/" + config.msix.customManifestPath, root), "utf8")
		expect(manifest).toContain('<DeviceCapability Name="bluetooth"/>')
		expect(manifest).toContain('<rescap:Capability Name="runFullTrust"/>')
	})
})
