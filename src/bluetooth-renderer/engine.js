const failure = (code, message) => Object.assign(new Error(message), {code})
const mapError = error => {
	if (error.code) return error
	if (["SecurityError", "NotAllowedError"].includes(error.name)) return failure("BLE_PERMISSION_DENIED", error.message)
	if (error.name === "NotFoundError") return failure("BLE_SERVICE_NOT_FOUND", error.message)
	return failure("BLE_CONNECTION_ERROR", error.message || "Bluetooth connection failed")
}

export class BluetoothEngine {
	constructor(bluetooth) {
		this.bluetooth = bluetooth
		this.devices = new Map()
		this.owners = new Map()
		this.sessions = new Map()
	}
	assertAvailable() { if (!this.bluetooth?.requestDevice) throw failure("BLE_UNSUPPORTED", "Web Bluetooth is unavailable") }
	async choose(serviceUuid) {
		this.assertAvailable()
		const device = await this.bluetooth.requestDevice({acceptAllDevices: true, optionalServices: [serviceUuid]})
		this.devices.set(device.id + ":" + serviceUuid, device)
		return {deviceId: device.id, deviceName: device.name || ""}
	}
	async prepare(target) {
		this.assertAvailable()
		const key = target.deviceId + ":" + target.serviceUuid
		if (this.devices.has(key)) return
		const granted = this.bluetooth.getDevices ? await this.bluetooth.getDevices() : []
		const device = granted.find(item => item.id === target.deviceId)
		if (device) { this.devices.set(key, device); return }
		// The main-process chooser only accepts the saved native selection ID here.
		const restored = await this.choose(target.serviceUuid)
		const selected = this.devices.get(restored.deviceId + ":" + target.serviceUuid)
		this.devices.set(key, selected)
	}
	attach({sessionId, target, limits}, port) {
		const device = this.devices.get(target.deviceId + ":" + target.serviceUuid)
		const session = {sessionId, target, port, device, cancelled: false, ready: false, pending: new Map(), pendingBytes: 0, queuedBytes: 0, queuedItems: 0, sequence: 0, writes: Promise.resolve(), controller: new AbortController()}
		this.sessions.set(sessionId, session)
		const post = message => { if (!session.cancelled) port.postMessage({...message, sessionId}) }
		const fail = error => { post({type: "error", code: mapError(error).code, message: error.message}); close() }
		const close = () => {
			if (session.cancelled) return
			session.cancelled = true; session.ready = false; session.controller.abort()
			device?.removeEventListener("gattserverdisconnected", disconnected)
			session.characteristic?.removeEventListener("characteristicvaluechanged", notification)
			if (this.owners.get(device) === session) { this.owners.delete(device); device.gatt.disconnect() }
			this.sessions.delete(sessionId)
			session.pending.clear(); session.pendingBytes = 0
			port.postMessage({type: "closed", sessionId}); port.close()
		}
		const operation = (fn, timeout) => new Promise((resolve, reject) => {
			const abort = () => finish(failure("SESSION_CANCELLED", "Bluetooth operation cancelled"))
			let done = false
			const timer = setTimeout(() => finish(failure("BLE_TIMEOUT", "Bluetooth operation timed out")), timeout)
			const finish = (error, value) => {
				if (done) return
				done = true; clearTimeout(timer); session.controller.signal.removeEventListener("abort", abort)
				error ? reject(error) : resolve(value)
			}
			if (session.cancelled) { abort(); return }
			session.controller.signal.addEventListener("abort", abort, {once: true})
			Promise.resolve().then(() => { if (session.cancelled) throw failure("SESSION_CANCELLED", "Bluetooth operation cancelled"); return fn() }).then(value => {
				if (done && !this.owners.has(device)) device?.gatt.disconnect()
				finish(null, value)
			}, error => finish(mapError(error)))
		})
		const disconnected = () => { if (!session.cancelled && !device.gatt.connected) fail(failure("BLE_DISCONNECTED", "Bluetooth device disconnected")) }
		const notification = event => {
			if (!session.ready || session.cancelled || this.owners.get(device) !== session) return
			const value = event.target.value
			const data = new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice()
			if (session.pendingBytes + data.byteLength > limits.bytes || session.pending.size >= limits.items) { fail(failure("QUEUE_OVERFLOW", "Bluetooth receive queue is full")); return }
			const id = session.sequence++
			session.pending.set(id, data.byteLength); session.pendingBytes += data.byteLength
			post({type: "data", id, data: data.buffer})
		}
		port.onmessage = ({data: message}) => {
			if (message.sessionId !== sessionId || session.cancelled) return
			if (message.type === "close") { close(); return }
			if (message.type === "data-ack" && session.pending.has(message.id)) { session.pendingBytes -= session.pending.get(message.id); session.pending.delete(message.id); return }
			if (message.type !== "write") return
			const data = new Uint8Array(message.data)
			if (!session.ready || session.queuedBytes + data.length > limits.bytes || session.queuedItems >= limits.items) { fail(failure("QUEUE_OVERFLOW", "Bluetooth write queue is unavailable or full")); return }
			session.queuedBytes += data.length; session.queuedItems++
			session.writes = session.writes.then(async () => {
				if (session.cancelled) return
				try {
					for (let offset = 0; offset < data.length; offset += target.writeChunkBytes) {
						const chunk = data.slice(offset, offset + target.writeChunkBytes)
						const characteristic = session.characteristic
						await operation(() => characteristic.properties.writeWithoutResponse && characteristic.writeValueWithoutResponse
							? characteristic.writeValueWithoutResponse(chunk) : characteristic.writeValueWithResponse(chunk), 5000)
						post({type: "write-progress", id: message.id})
					}
					post({type: "write-ack", id: message.id})
				} catch (error) { fail(error) }
				finally { session.queuedBytes -= data.length; session.queuedItems-- }
			})
		}
		port.start()
		;(async () => {
			try {
				if (!device?.gatt) throw failure("BLE_DEVICE_UNAVAILABLE", "Select the Bluetooth device again")
				if (this.owners.has(device)) throw failure("BLUETOOTH_CONFLICT", "Bluetooth device is already in use")
				this.owners.set(device, session)
				device.addEventListener("gattserverdisconnected", disconnected)
				const server = await operation(() => device.gatt.connect(), 15000)
				const service = await operation(() => server.getPrimaryService(target.serviceUuid), 5000)
				const characteristics = await operation(() => service.getCharacteristics(), 5000)
				const characteristic = characteristics.find(item => (item.properties.notify || item.properties.indicate) && (item.properties.write || item.properties.writeWithoutResponse))
				if (!characteristic) throw failure("BLE_SERIAL_CHARACTERISTIC_NOT_FOUND", "No compatible BLE serial characteristic was found")
				session.characteristic = characteristic
				characteristic.addEventListener("characteristicvaluechanged", notification)
				await operation(() => characteristic.startNotifications(), 5000)
				if (session.cancelled) return
				session.ready = true; post({type: "ready"})
			} catch (error) { if (!session.cancelled) fail(error) }
		})()
		return {close}
	}
}

if (typeof window !== "undefined") {
	const engine = new BluetoothEngine(navigator.bluetooth)
	Object.defineProperty(window, "bluetoothEngine", {value: engine})
	window.addEventListener("message", event => {
		if (event.source !== window || event.data?.type !== "cloudbridge-bluetooth-session" || event.ports.length !== 1) return
		engine.attach(event.data.payload, event.ports[0])
	})
}
