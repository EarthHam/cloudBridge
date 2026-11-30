const path = require("node:path")
const fs = require("node:fs/promises")
const assert = require("node:assert/strict")
const {app} = require("electron")
const {BluetoothHost} = require("../../../src/main/bluetooth/BluetoothHost.cjs")
const {DEFAULT_BLE_SERVICE_UUID} = require("../../../src/shared/bluetooth.cjs")
app.setPath("userData", process.env.CLOUD_BRIDGE_USER_DATA)
app.on("window-all-closed", () => null)
const wait = async check => {
	const deadline = Date.now() + 4000
	while (!await check()) { if (Date.now() > deadline) throw new Error("Bluetooth smoke check timed out"); await new Promise(resolve => setTimeout(resolve, 10)) }
}
app.whenReady().then(async () => {
	let host, exitCode = 0
	const selected = [], lists = [], received = [], errors = []
	try {
		host = new BluetoothHost({appRoot: path.resolve(__dirname, "../../.."), log: {info() {}, warn() {}}, getMainWindow: () => null, getLocale: () => "en", onDevices: payload => {
			lists.push(payload.devices)
			if (payload.devices.some(device => device.deviceId === "native-radio")) host.select(payload.requestId, "native-radio")
		}})
		await host.ensureWindow()
		const mock = await fs.readFile(path.join(__dirname, "mock-bluetooth.js"), "utf8")
		await host.window.webContents.executeJavaScript(mock)
		const emitDevices = devices => host.window.webContents.emit("select-bluetooth-device", {preventDefault() {}}, devices, id => { selected.push(id); host.window.webContents.executeJavaScript("window.mockSelect(" + Boolean(id) + ")") })
		const choosing = host.choose("FFF0")
		await wait(() => host.window.webContents.executeJavaScript("Boolean(window.mockSelect)"))
		emitDevices([{deviceId: "other", deviceName: "Other"}])
		emitDevices([{deviceId: "native-radio", deviceName: "Mock Radio"}, {deviceId: "other", deviceName: "Other"}])
		const descriptor = await choosing
		assert.equal(descriptor.selectionId, "native-radio"); assert.equal(descriptor.deviceId, "web-radio"); assert.equal(lists.at(-1).length, 2)
		assert.throws(() => host.trusted({sender: host.window.webContents}), /Untrusted/)
		const target = {...descriptor, serviceUuid: DEFAULT_BLE_SERVICE_UUID, writeChunkBytes: 20}
		const session = await host.openSession({instanceId: "test", target, onData: data => received.push([...data]), onError: error => errors.push(error.code)})
		await Promise.all([session.write(Buffer.alloc(45, 255)), session.write(Buffer.from([0, 13, 10]))])
		assert.deepEqual(await host.window.webContents.executeJavaScript("window.mockWrites.map(bytes => bytes.length)"), [20, 20, 5, 3])
		await host.window.webContents.executeJavaScript("window.mockNotify([0, 255, 128, 13, 10])")
		await wait(() => received.length === 1)
		assert.deepEqual(received[0], [0, 255, 128, 13, 10])
		await assert.rejects(session.write(Buffer.alloc(1024 * 1024 + 1)), error => error.code === "QUEUE_OVERFLOW")
		await host.window.webContents.executeJavaScript("window.mockDisconnect()")
		await wait(() => host.sessions.size === 0)
		assert.deepEqual(errors, ["BLE_DISCONNECTED"])
		await session.close()
		// Recreate the engine to exercise saved native-ID selection, not an in-memory device.
		host.window.destroy(); await host.ensureWindow(); await host.window.webContents.executeJavaScript(mock)
		const restoring = host.openSession({instanceId: "restored", target, onData() {}, onError: error => errors.push(error.code)})
		await wait(() => host.window.webContents.executeJavaScript("Boolean(window.mockSelect)"))
		emitDevices([{deviceId: "other", deviceName: "Mock Radio"}])
		assert.equal(selected.at(-1), "native-radio")
		emitDevices([{deviceId: "native-radio", deviceName: "Mock Radio"}])
		const restored = await restoring
		await restored.close(); assert.equal(host.sessions.size, 0)
		const controller = new AbortController()
		await host.window.webContents.executeJavaScript("window.mockHang = true")
		const starting = host.openSession({instanceId: "cancelled", target, signal: controller.signal, onData() {}, onError() {}})
		await wait(() => host.window.webContents.executeJavaScript("window.bluetoothEngine.sessions.size === 1"))
		controller.abort(); await assert.rejects(starting, error => error.code === "SESSION_CANCELLED")
		assert.equal(host.sessions.size, 0)
		const cancelled = host.choose("FFF0")
		await wait(() => host.window.webContents.executeJavaScript("Boolean(window.mockSelect)"))
		emitDevices([{deviceId: "other", deviceName: "Other"}])
		host.cancel(host.pendingSelection.id)
		await assert.rejects(cancelled, error => error.code === "SESSION_CANCELLED")
		assert.equal(host.pendingSelection, null)
		// A queued connection can be cancelled while a different chooser is active.
		const blocking = host.choose("FFF0")
		await wait(() => host.window.webContents.executeJavaScript("Boolean(window.mockSelect)"))
		const queuedController = new AbortController()
		const queued = host.openSession({instanceId: "queued", target, signal: queuedController.signal, onData() {}, onError() {}})
		queuedController.abort()
		await assert.rejects(queued, error => error.code === "SESSION_CANCELLED")
		assert.equal(host.sessions.size, 0)
		emitDevices([{deviceId: "other", deviceName: "Other"}]); host.cancel()
		await assert.rejects(blocking, error => error.code === "SESSION_CANCELLED")
		console.log(JSON.stringify({bluetoothSmoke: "passed", binaryRoundTrip: true, restored: true, cancelled: true, sessions: host.sessions.size}))
	} catch (error) { console.error(error); exitCode = 1 }
	finally { await host?.close(); app.exit(exitCode) }
})
