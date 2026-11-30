import fs from "node:fs"
import vm from "node:vm"
import {createRequire} from "node:module"
import net from "node:net"
import WebSocket from "ws"
import {describe, expect, it, vi} from "vitest"
import runtimeModule from "../../src/main/instances/BluetoothRuntime.cjs"
import schemas from "../../src/shared/schemas.cjs"
import bluetooth from "../../src/shared/bluetooth.cjs"
import registryModule from "../../src/main/instances/ResourceRegistry.cjs"
import managerModule from "../../src/main/instances/InstanceManager.cjs"
import {advancedInstance} from "./helpers.js"
const target = {deviceId: "web-id", selectionId: "native-id", deviceName: "Radio", serviceUuid: "FFF0", writeChunkBytes: 20}
const config = kind => ({...advancedInstance(), kind, listenPort: kind === "serial-ble" ? null : 0, bluetooth: target, serial: kind === "serial-ble" ? {enabled: true, path: "fake", baudRate: 9600, connectionMode: "native_usb_cdc"} : null})
const fixture = (kind = "tcp-ble", Runtime = runtimeModule.BluetoothRuntime) => {
	const sessions = [], callbacks = []
	const host = {openSession: vi.fn(async options => {
		callbacks.push(options)
		const session = {write: vi.fn(async () => {}), close: vi.fn(async () => {})}
		sessions.push(session); return session
	})}
	const log = {info: vi.fn(), warn: vi.fn(), error: vi.fn()}
	const onStatus = vi.fn()
	const runtime = new Runtime({instance: config(kind), log, bluetoothHost: host, onStatus})
	return {runtime, host, sessions, callbacks, log, onStatus}
}

describe("Bluetooth instances", () => {
	it("validates all three modes and normalizes UUIDs without requiring a serial listener", () => {
		for (const kind of ["serial-ble", "tcp-ble", "websocket-ble"]) {
			const instance = config(kind); if (kind !== "serial-ble") instance.listenPort = 17080
			expect(schemas.instanceSchema.parse(instance).bluetooth.serviceUuid).toBe(bluetooth.DEFAULT_BLE_SERVICE_UUID)
			expect(schemas.instanceSchema.safeParse({...instance, bluetooth: null}).success).toBe(false)
			expect(schemas.instanceSchema.safeParse({...instance, bluetooth: {...target, writeChunkBytes: 513}}).success).toBe(false)
		}
		expect(() => bluetooth.normalizeBleServiceUuid("garbage")).toThrow()
		expect(bluetooth.normalizeBleServiceUuid("0xFFF0")).toBe(bluetooth.DEFAULT_BLE_SERVICE_UUID)
	})
	it("reserves BLE devices across modes and gives serial mode no network lease or endpoints", () => {
		const registry = new registryModule.ResourceRegistry()
		registry.acquire(config("serial-ble"))
		expect(registryModule.collectResources(config("serial-ble")).listener).toBe(null)
		expect(() => registry.acquire({...config("tcp-ble"), id: "another"})).toThrow(/Bluetooth/)
		registry.release(config("serial-ble").id)
		expect(() => registry.acquire({...config("tcp-ble"), id: "another"})).not.toThrow()
		const instance = config("serial-ble")
		const manager = new managerModule.InstanceManager({configStore: {getInstances: () => [instance]}, log: {warn: vi.fn()}})
		expect(manager.view(instance).endpoints).toEqual([])
		expect(manager.defaults("serial-ble")).toMatchObject({listenPort: null, bluetooth: {deviceId: "", writeChunkBytes: 20}, serial: {enabled: true}})
	})
	it.each(["tcp-ble", "websocket-ble"])("forwards binary data both ways for %s and logs complete bytes", async kind => {
		const f = fixture(kind); let client
		try {
			await f.runtime.start(); await vi.waitFor(() => expect(f.runtime.health().bluetoothConnected).toBe(true))
			const port = f.runtime.server.address().port
			if (kind === "tcp-ble") { client = net.createConnection({host: "127.0.0.1", port}); await new Promise(resolve => client.once("connect", resolve)) }
			else { client = new WebSocket("ws://127.0.0.1:" + port); await new Promise(resolve => client.once("open", resolve)) }
			const bytes = Buffer.from([0, 255, 128, 13, 10])
			if (kind === "tcp-ble") client.write(bytes); else client.send(bytes)
			await vi.waitFor(() => expect(f.sessions[0].write).toHaveBeenCalledWith(bytes))
			const incoming = new Promise(resolve => client.once(kind === "tcp-ble" ? "data" : "message", resolve))
			f.callbacks[0].onData(bytes)
			expect(Buffer.from(await incoming)).toEqual(bytes)
			await vi.waitFor(() => expect(f.log.info.mock.calls.filter(([, message, details]) => message === "Communication data" && details.status === "sent")).toHaveLength(2))
			expect(f.log.info.mock.calls.filter(([, message]) => message === "Communication data").every(([, , details]) => details.hex === "00 FF 80 0D 0A")).toBe(true)
		} finally { if (kind === "tcp-ble") client?.destroy(); else client?.terminate(); await f.runtime.stop() }
	})
	it("rejects clients while BLE is unavailable and stops retrying on invalid authorization", async () => {
		const f = fixture(); f.host.openSession.mockRejectedValue(Object.assign(new Error("reselect"), {code: "BLE_DEVICE_UNAVAILABLE"}))
		try {
			await f.runtime.start(); await vi.waitFor(() => expect(f.onStatus).toHaveBeenCalledWith("degraded", expect.objectContaining({code: "BLE_DEVICE_UNAVAILABLE"})))
			const socket = net.createConnection({host: "127.0.0.1", port: f.runtime.server.address().port})
			await new Promise(resolve => socket.once("close", resolve))
			expect(f.host.openSession).toHaveBeenCalledTimes(1)
			expect(f.runtime.retryTimer).toBeUndefined()
		} finally { await f.runtime.stop() }
	})
	it("reconnects after a loss, drops the old peer and ignores stale data", async () => {
		const f = fixture(); let client
		try {
			await f.runtime.start(); await vi.waitFor(() => expect(f.runtime.health().bluetoothConnected).toBe(true))
			client = net.createConnection({host: "127.0.0.1", port: f.runtime.server.address().port}); await new Promise(resolve => client.once("connect", resolve))
			const disconnected = new Promise(resolve => client.once("close", resolve))
			f.callbacks[0].onError(Object.assign(new Error("gone"), {code: "BLE_DISCONNECTED"}))
			await disconnected
			await vi.waitFor(() => expect(f.host.openSession).toHaveBeenCalledTimes(2), {timeout: 2500})
			await vi.waitFor(() => expect(f.runtime.health().bluetoothConnected).toBe(true))
			const previous = f.runtime.health().sentBytes
			f.callbacks[0].onData(Buffer.from([99]))
			expect(f.runtime.health().sentBytes).toBe(previous)
		} finally { client?.destroy(); await f.runtime.stop() }
	})
	it("cancels an in-flight BLE initialization without waiting for its connection timeout", async () => {
		const f = fixture()
		f.host.openSession.mockImplementation(({signal}) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(Object.assign(new Error("cancelled"), {code: "SESSION_CANCELLED"})), {once: true})))
		await f.runtime.start(); await vi.waitFor(() => expect(f.host.openSession).toHaveBeenCalled())
		await f.runtime.stop()
		expect(f.runtime.scope.stopping).toBe(true)
		expect(f.runtime.retryTimer).toBeUndefined()
	})
	it("uses raw serial mode, does not create a listener, and releases serial on BLE loss", async () => {
		let serialOptions, releaseSerial
		const serialGate = new Promise(resolve => { releaseSerial = resolve })
		class SerialSession {
			constructor(options) { serialOptions = options; this.start = vi.fn(() => serialGate); this.close = vi.fn(async () => {}) }
		}
		const file = new URL("../../src/main/instances/BluetoothRuntime.cjs", import.meta.url), actualRequire = createRequire(file), module = {exports: {}}
		vm.runInNewContext(fs.readFileSync(file, "utf8"), {module, require: name => name === "../serial/SerialSession.cjs" ? {SerialSession} : actualRequire(name), AbortController, AbortSignal, Buffer, setTimeout, clearTimeout})
		const f = fixture("serial-ble", module.exports.BluetoothRuntime)
		try {
			await f.runtime.start(); await vi.waitFor(() => expect(serialOptions).toBeTruthy())
			expect(f.runtime.server).toBe(null); expect(serialOptions.raw).toBe(true)
			const received = []
			serialOptions.peer.onData(data => received.push(data))
			const earlyNotification = f.callbacks[0].onData(Buffer.from("RTS=1"))
			expect(received).toEqual([])
			releaseSerial(); await earlyNotification
			await vi.waitFor(() => expect(f.runtime.health().bluetoothConnected).toBe(true))
			expect(received).toEqual([Buffer.from("RTS=1")])
			serialOptions.peer.send(Buffer.from([0, 255]), null, () => {})
			await vi.waitFor(() => expect(f.sessions[0].write).toHaveBeenCalledWith(Buffer.from([0, 255])))
			const serial = f.runtime.serialSession
			f.callbacks[0].onError(Object.assign(new Error("missing service"), {code: "BLE_SERVICE_NOT_FOUND"}))
			await vi.waitFor(() => expect(serial.close).toHaveBeenCalled())
			expect(f.runtime.health().bluetoothConnected).toBe(false)
		} finally { await f.runtime.stop() }
	})
	it("preserves exclusive serial resources across BLE retries", () => {
		const registry = new registryModule.ResourceRegistry(); registry.acquire(config("serial-ble"))
		expect(() => registry.acquire({...advancedInstance(), id: "other", kind: "tcp-serial", serial: config("serial-ble").serial})).toThrow(/Serial/)
	})
})
