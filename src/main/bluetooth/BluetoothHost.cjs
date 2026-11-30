const path = require("node:path")
const {randomUUID} = require("node:crypto")
const {BrowserWindow, MessageChannelMain, dialog} = require("electron")
const {AppError} = require("../errors/AppError.cjs")
const {normalizeBleServiceUuid} = require("../../shared/bluetooth.cjs")
const {MAX_PENDING_BYTES, MAX_PENDING_ITEMS, MAX_FRAME_BYTES} = require("../../shared/constants.cjs")
const cancelled = () => new AppError("SESSION_CANCELLED", "Bluetooth session was cancelled")

class BluetoothHost {
	constructor({appRoot, log, onDevices, getMainWindow, getLocale}) {
		Object.assign(this, {appRoot, log, onDevices, getMainWindow, getLocale})
		this.window = null
		this.sessions = new Map()
		this.selectionQueue = Promise.resolve()
		this.pendingSelection = null
		this.manualSelection = null
		this.shuttingDown = false
	}
	trusted(event) {
		const window = this.getMainWindow()
		if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new AppError("ACCESS_DENIED", "Untrusted Bluetooth request")
	}
	async ensureWindow() {
		if (this.shuttingDown) throw cancelled()
		if (this.window && !this.window.isDestroyed()) return this.readyPromise
		const window = new BrowserWindow({show: false, webPreferences: {
			preload: path.join(this.appRoot, "src/preload/bluetooth.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false
		}})
		this.window = window
		window.webContents.setWindowOpenHandler(() => ({action: "deny"}))
		window.webContents.on("will-navigate", event => event.preventDefault())
		window.webContents.on("select-bluetooth-device", (event, devices, callback) => {
			event.preventDefault()
			const pending = this.pendingSelection
			if (!pending) { callback(""); return }
			pending.callback = callback
			for (const device of devices) pending.devices.set(device.deviceId, {deviceId: device.deviceId, deviceName: device.deviceName || ""})
			if (pending.target) {
				if (pending.devices.has(pending.target.selectionId)) this.finishSelection(pending.target.selectionId)
			} else this.onDevices({requestId: pending.id, devices: [...pending.devices.values()]})
		})
		const crashed = () => {
			if (this.window !== window) return
			this.finishSelection("")
			const error = new AppError("BLE_HOST_FAILED", "Bluetooth engine stopped unexpectedly")
			for (const session of [...this.sessions.values()]) session.fail(error)
			this.window = null; this.readyPromise = null
			if (!window.isDestroyed()) window.destroy()
		}
		window.webContents.on("render-process-gone", crashed)
		window.on("closed", crashed)
		window.webContents.session.setBluetoothPairingHandler(async (details, callback) => {
			const frame = details.frame
			if (this.shuttingDown || (frame?.top || frame) !== window.webContents.mainFrame || !["confirm", "confirmPin"].includes(details.pairingKind)) { callback({confirmed: false}); return }
			const chinese = this.getLocale() === "zh-CN"
			const pin = details.pairingKind === "confirmPin" ? String(details.pin || "") : ""
			try {
				const result = await dialog.showMessageBox(this.getMainWindow(), {type: "question", title: chinese ? "蓝牙配对" : "Bluetooth pairing", message: pin ? (chinese ? "请确认设备配对码：" + pin : "Confirm the device pairing code: " + pin) : (chinese ? "是否允许与该蓝牙设备配对？" : "Allow pairing with this Bluetooth device?"), buttons: chinese ? ["取消", "允许"] : ["Cancel", "Allow"], defaultId: 1, cancelId: 0, noLink: true})
				callback({confirmed: !this.shuttingDown && result.response === 1})
			} catch { callback({confirmed: false}) }
		})
		this.readyPromise = window.loadFile(path.join(this.appRoot, "src/bluetooth-renderer/index.html"))
		return this.readyPromise
	}
	finishSelection(deviceId) {
		const pending = this.pendingSelection
		if (!pending?.callback) return false
		const callback = pending.callback
		pending.callback = null
		pending.selectedId = deviceId
		callback(deviceId)
		return true
	}
	select(requestId, deviceId) {
		const pending = this.pendingSelection
		if (!pending || pending.target || pending.id !== requestId || !pending.devices.has(deviceId)) throw new AppError("BLE_SELECTION_EXPIRED", "Bluetooth selection expired")
		return this.finishSelection(deviceId)
	}
	cancel(requestId) {
		const pending = this.pendingSelection
		if (!this.manualSelection || (requestId && (!pending || pending.target || pending.id !== requestId))) return false
		this.manualSelection.abort()
		return true
	}
	withSelection(method, target, serviceUuid, signal) {
		const operation = this.selectionQueue.catch(() => null).then(async () => {
			if (signal?.aborted || this.shuttingDown) throw cancelled()
			await this.ensureWindow()
			if (signal?.aborted) throw cancelled()
			let rejectAbort
			const aborted = new Promise((_resolve, reject) => { rejectAbort = reject })
			const pending = {id: randomUUID(), target, devices: new Map(), selectedId: "", callback: null}
			pending.abort = () => { this.finishSelection(""); rejectAbort(cancelled()) }
			this.pendingSelection = pending
			const abort = pending.abort
			signal?.addEventListener("abort", abort, {once: true})
			const timer = setTimeout(() => { this.finishSelection(""); rejectAbort(new AppError(target ? "BLE_TIMEOUT" : "BLE_SELECTION_CANCELLED", "Bluetooth device selection timed out")) }, 30_000)
			try {
				const payload = target || serviceUuid
				const request = this.window.webContents.executeJavaScript("window.bluetoothEngine." + method + "(" + JSON.stringify(payload) + ").then(value => ({ok: true, value}), error => ({ok: false, error: {name: error.name, code: error.code, message: error.message}}))", true)
				const response = await Promise.race([request, aborted])
				if (!response.ok) throw new AppError(response.error.code || (response.error.name === "NotFoundError" ? (target ? "BLE_DEVICE_UNAVAILABLE" : "BLE_SELECTION_CANCELLED") : "BLE_PERMISSION_DENIED"), response.error.message)
				const result = response.value
				if (signal?.aborted) throw cancelled()
				return result ? {...result, selectionId: pending.selectedId} : null
			} catch (error) {
				if (error.code) throw error
				throw new AppError(error.name === "NotFoundError" ? "BLE_SELECTION_CANCELLED" : "BLE_PERMISSION_DENIED", error.message)
			} finally {
				clearTimeout(timer); signal?.removeEventListener("abort", abort)
				if (this.pendingSelection === pending) { this.finishSelection(""); this.pendingSelection = null }
			}
		})
		this.selectionQueue = operation.catch(() => null)
		if (!signal) return operation
		return new Promise((resolve, reject) => {
			const abort = () => { signal.removeEventListener("abort", abort); reject(cancelled()) }
			if (signal.aborted) abort()
			else signal.addEventListener("abort", abort, {once: true})
			operation.then(value => { signal.removeEventListener("abort", abort); resolve(value) }, error => { signal.removeEventListener("abort", abort); reject(error) })
		})
	}
	async choose(serviceUuid) {
		if (this.manualSelection) throw new AppError("BLE_SELECTION_IN_PROGRESS", "Bluetooth selection is already in progress")
		const uuid = normalizeBleServiceUuid(serviceUuid), controller = new AbortController()
		this.manualSelection = controller
		let abort
		try {
			const aborted = new Promise((_resolve, reject) => { abort = () => reject(cancelled()); controller.signal.addEventListener("abort", abort, {once: true}) })
			return await Promise.race([this.withSelection("choose", null, uuid, controller.signal), aborted])
		} finally {
			controller.signal.removeEventListener("abort", abort)
			if (this.manualSelection === controller) this.manualSelection = null
		}
	}
	async openSession({instanceId, target, onData, onError, signal}) {
		if (this.sessions.has(instanceId)) throw new AppError("BLUETOOTH_CONFLICT", "Bluetooth session is already active")
		if (signal?.aborted) throw cancelled()
		const sessionId = randomUUID(), controller = new AbortController()
		const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
		let port, ownerWindow, startupTimer, writeTimer, closeTimer, readyResolve, readyReject, closedResolve
		let closed = false, disconnected = false, active = null, nextPacket = 0, pendingBytes = 0
		const queue = []
		const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject })
		ready.catch(() => null)
		const closedPromise = new Promise(resolve => { closedResolve = resolve })
		const post = message => port?.postMessage({...message, sessionId})
		const pump = () => {
			if (closed || active || !queue.length) return
			active = queue.shift()
			post({type: "write", id: active.id, data: Uint8Array.from(active.data).buffer})
			watchWrite()
		}
		const watchWrite = () => { clearTimeout(writeTimer); writeTimer = setTimeout(() => session.fail(new AppError("BLE_TIMEOUT", "Bluetooth write timed out")), 6000) }
		const session = {
			write: data => new Promise((resolve, reject) => {
				if (closed) { reject(cancelled()); return }
				if (pendingBytes + data.length > MAX_PENDING_BYTES || queue.length + (active ? 1 : 0) >= MAX_PENDING_ITEMS) { reject(new AppError("QUEUE_OVERFLOW", "Bluetooth write queue is full")); return }
				const item = {id: nextPacket++, data: Buffer.from(data), resolve, reject}
				pendingBytes += item.data.length; queue.push(item); pump()
			}),
			fail: error => { if (closed) return; readyReject(error); onError(error); session.close() },
			close: () => {
				if (closed) return closedPromise
				closed = true; controller.abort(); signal?.removeEventListener("abort", abort)
				clearTimeout(startupTimer); clearTimeout(writeTimer); readyReject(cancelled())
				for (const item of [...(active ? [active] : []), ...queue]) item.reject(cancelled())
				active = null; queue.length = 0; pendingBytes = 0
				if (this.sessions.get(instanceId) === session) this.sessions.delete(instanceId)
				if (port && !disconnected) {
					post({type: "close"})
					closeTimer = setTimeout(() => { if (this.window === ownerWindow && !ownerWindow.isDestroyed()) ownerWindow.destroy(); closedResolve() }, 2000)
				} else closedResolve()
				return closedPromise.finally(() => { clearTimeout(closeTimer); port?.close() })
			}
		}
		const abort = () => session.close()
		this.sessions.set(instanceId, session)
		signal?.addEventListener("abort", abort, {once: true})
		try {
			await this.withSelection("prepare", target, target.serviceUuid, combined)
			if (closed || combined.aborted) throw cancelled()
			ownerWindow = this.window
			const {port1, port2} = new MessageChannelMain()
			port = port1
			port.on("message", ({data: message}) => {
				if (message.sessionId !== sessionId) return
				if (message.type === "closed") { closedResolve(); return }
				if (closed) return
				if (message.type === "ready") { clearTimeout(startupTimer); readyResolve() }
				else if (message.type === "write-progress" && active?.id === message.id) watchWrite()
				else if (message.type === "write-ack" && active?.id === message.id) {
					clearTimeout(writeTimer); const item = active; active = null; pendingBytes -= item.data.length; item.resolve(); pump()
				} else if (message.type === "data") {
					const data = Buffer.from(message.data)
					if (data.length > MAX_FRAME_BYTES) { session.fail(new AppError("FRAME_TOO_LARGE", "Bluetooth notification is too large")); return }
					Promise.resolve().then(() => { if (!closed) return onData(data) }).then(() => { if (!closed) post({type: "data-ack", id: message.id}) }, error => session.fail(error))
				} else if (message.type === "error") session.fail(new AppError(message.code || "BLE_CONNECTION_ERROR", message.message))
			})
			port.on("close", () => { disconnected = true; closedResolve(); if (!closed) session.fail(new AppError("BLE_HOST_FAILED", "Bluetooth channel closed")) })
			port.start()
			startupTimer = setTimeout(() => session.fail(new AppError("BLE_TIMEOUT", "Bluetooth startup timed out")), 32_000)
			ownerWindow.webContents.postMessage("bluetooth-host:session", {sessionId, target, limits: {bytes: MAX_PENDING_BYTES, items: MAX_PENDING_ITEMS}}, [port2])
			await ready
			if (closed || combined.aborted) throw cancelled()
			return session
		} catch (error) { await session.close(); throw error }
	}
	async close() {
		this.shuttingDown = true
		this.manualSelection?.abort()
		this.pendingSelection?.abort()
		await Promise.allSettled([...this.sessions.values()].map(session => session.close()))
		if (this.window && !this.window.isDestroyed()) this.window.destroy()
		this.window = null
	}
}
module.exports = {BluetoothHost}
