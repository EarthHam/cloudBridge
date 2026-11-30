import {describe, expect, it, vi} from "vitest"
import {BluetoothEngine} from "../../src/bluetooth-renderer/engine.js"

const events = object => {
	const handlers = new Map()
	object.addEventListener = (name, fn) => handlers.set(name, fn)
	object.removeEventListener = (name, fn) => { if (handlers.get(name) === fn) handlers.delete(name) }
	object.emit = (name, event = {}) => handlers.get(name)?.(event)
	return object
}
const fixture = (properties = {notify: true, writeWithoutResponse: true}) => {
	const writes = []
	const characteristic = events({properties, startNotifications: vi.fn(async () => null), writeValueWithoutResponse: vi.fn(async data => writes.push([...data])), writeValueWithResponse: vi.fn(async data => writes.push([...data]))})
	const service = {getCharacteristics: vi.fn(async () => [characteristic])}
	const device = events({id: "web-id", name: "Radio"})
	const gatt = {connected: false, getPrimaryService: vi.fn(async () => service), connect: vi.fn(async () => { gatt.connected = true; return gatt }), disconnect: vi.fn(() => { gatt.connected = false })}
	device.gatt = gatt
	const bluetooth = {requestDevice: vi.fn(async () => device), getDevices: vi.fn(async () => [device])}
	const engine = new BluetoothEngine(bluetooth)
	const target = {deviceId: device.id, selectionId: "native-id", serviceUuid: "0000fff0-0000-1000-8000-00805f9b34fb", writeChunkBytes: 2}
	const messages = []
	const port = {postMessage: message => messages.push(message), start: vi.fn(), close: vi.fn()}
	const send = message => port.onmessage({data: {sessionId: "session", ...message}})
	return {engine, bluetooth, device, gatt, characteristic, service, target, port, messages, writes, send}
}
const open = async f => {
	await f.engine.prepare(f.target)
	f.session = f.engine.attach({sessionId: "session", target: f.target, limits: {bytes: 1024, items: 4}}, f.port)
	await vi.waitFor(() => expect(f.messages.some(item => item.type === "ready")).toBe(true))
}

describe("Web Bluetooth transport", () => {
	it("restores only the saved granted ID and discovers the configured service", async () => {
		const f = fixture(); await open(f)
		expect(f.bluetooth.requestDevice).not.toHaveBeenCalled()
		expect(f.gatt.getPrimaryService).toHaveBeenCalledWith(f.target.serviceUuid)
		f.session.close()
	})
	it("requests only the configured optional service when authorization must be restored", async () => {
		const f = fixture(); f.bluetooth.getDevices.mockResolvedValue([{id: "other-id"}])
		await f.engine.prepare(f.target)
		expect(f.bluetooth.requestDevice).toHaveBeenCalledWith({acceptAllDevices: true, optionalServices: [f.target.serviceUuid]})
	})
	it("writes binary chunks sequentially without response and acknowledges the whole payload once", async () => {
		const f = fixture(); await open(f)
		f.send({type: "write", id: 7, data: Uint8Array.from([0, 255, 13, 10, 128]).buffer})
		await vi.waitFor(() => expect(f.messages.some(item => item.type === "write-ack")).toBe(true))
		expect(f.writes).toEqual([[0, 255], [13, 10], [128]])
		expect(f.characteristic.writeValueWithResponse).not.toHaveBeenCalled()
		expect(f.messages.filter(item => item.type === "write-ack")).toHaveLength(1)
		f.session.close()
	})
	it("uses response writes and indication when those are the supported properties", async () => {
		const f = fixture({indicate: true, write: true}); await open(f)
		f.send({type: "write", id: 1, data: Uint8Array.from([1, 2]).buffer})
		await vi.waitFor(() => expect(f.writes).toEqual([[1, 2]]))
		expect(f.characteristic.writeValueWithoutResponse).not.toHaveBeenCalled()
		f.session.close()
	})
	it("preserves notification DataView offsets and releases receive capacity only on matching acknowledgements", async () => {
		const f = fixture(); await open(f)
		f.characteristic.emit("characteristicvaluechanged", {target: {value: new DataView(Uint8Array.from([9, 0, 255, 9]).buffer, 1, 2)}})
		const packet = f.messages.find(item => item.type === "data")
		expect([...new Uint8Array(packet.data)]).toEqual([0, 255])
		expect(f.engine.sessions.get("session").pendingBytes).toBe(2)
		f.send({type: "data-ack", id: packet.id, sessionId: "old-session"})
		expect(f.engine.sessions.get("session").pendingBytes).toBe(2)
		f.send({type: "data-ack", id: packet.id})
		expect(f.engine.sessions.get("session").pendingBytes).toBe(0)
		f.session.close()
	})
	it("fails incompatible characteristics and missing services", async () => {
		for (const missingService of [false, true]) {
			const f = fixture({notify: true})
			if (missingService) f.gatt.getPrimaryService.mockRejectedValue(Object.assign(new Error("missing"), {name: "NotFoundError"}))
			await f.engine.prepare(f.target)
			f.engine.attach({sessionId: "session", target: f.target, limits: {bytes: 10, items: 2}}, f.port)
			await vi.waitFor(() => expect(f.messages.find(item => item.type === "error")?.code).toBe(missingService ? "BLE_SERVICE_NOT_FOUND" : "BLE_SERIAL_CHARACTERISTIC_NOT_FOUND"))
			expect(f.gatt.disconnect).toHaveBeenCalled()
		}
	})
	it("cancels initialization and disconnects a late GATT success", async () => {
		const f = fixture(); let complete
		f.gatt.connect.mockImplementation(() => new Promise(resolve => { complete = resolve }))
		await f.engine.prepare(f.target)
		const session = f.engine.attach({sessionId: "session", target: f.target, limits: {bytes: 10, items: 2}}, f.port)
		await vi.waitFor(() => expect(complete).toBeTypeOf("function"))
		session.close(); complete(f.gatt)
		await vi.waitFor(() => expect(f.gatt.disconnect).toHaveBeenCalledTimes(2))
		expect(f.messages.some(item => item.type === "ready")).toBe(false)
		expect(f.gatt.getPrimaryService).not.toHaveBeenCalled()
	})
	it("does not let a late old operation disconnect a newer owner", async () => {
		const f = fixture(); await f.engine.prepare(f.target); let complete
		f.gatt.connect.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
		const old = f.engine.attach({sessionId: "old", target: f.target, limits: {bytes: 10, items: 2}}, f.port)
		await vi.waitFor(() => expect(complete).toBeTypeOf("function")); old.close()
		await open(f); const count = f.gatt.disconnect.mock.calls.length
		complete(f.gatt); await Promise.resolve(); await Promise.resolve()
		expect(f.gatt.disconnect).toHaveBeenCalledTimes(count)
		f.session.close()
	})
	it("closes on notification overflow and ignores notifications after disconnection", async () => {
		const f = fixture(); await open(f)
		for (let i = 0; i < 5; i++) f.characteristic.emit("characteristicvaluechanged", {target: {value: new DataView(new Uint8Array([i]).buffer)}})
		expect(f.messages.find(item => item.type === "error")?.code).toBe("QUEUE_OVERFLOW")
		expect(f.engine.sessions.size).toBe(0)
		const count = f.messages.length
		f.characteristic.emit("characteristicvaluechanged", {target: {value: new DataView(new Uint8Array([99]).buffer)}})
		expect(f.messages).toHaveLength(count)
	})
	it("times out a stalled write without acknowledging or writing later chunks", async () => {
		const f = fixture(); await open(f)
		vi.useFakeTimers()
		try {
			f.characteristic.writeValueWithoutResponse.mockImplementation(() => new Promise(() => {}))
			f.send({type: "write", id: 1, data: new Uint8Array([1, 2, 3, 4]).buffer})
			await vi.advanceTimersByTimeAsync(5001)
			expect(f.messages.find(item => item.type === "error")?.code).toBe("BLE_TIMEOUT")
			expect(f.characteristic.writeValueWithoutResponse).toHaveBeenCalledTimes(1)
			expect(f.messages.some(item => item.type === "write-ack")).toBe(false)
		} finally { vi.useRealTimers(); f.session.close() }
	})
	it("times out a stalled GATT operation", async () => {
		vi.useFakeTimers()
		try {
			const f = fixture(); f.gatt.connect.mockImplementation(() => new Promise(() => {}))
			await f.engine.prepare(f.target)
			f.engine.attach({sessionId: "session", target: f.target, limits: {bytes: 10, items: 2}}, f.port)
			await vi.advanceTimersByTimeAsync(15001)
			expect(f.messages.find(item => item.type === "error")?.code).toBe("BLE_TIMEOUT")
			expect(f.gatt.disconnect).toHaveBeenCalled()
		} finally { vi.useRealTimers() }
	})
})
