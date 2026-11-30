const {EventEmitter} = require("node:events")
const {AdvancedRuntime} = require("./AdvancedRuntime.cjs")
const {SerialSession} = require("../serial/SerialSession.cjs")
const {fatalBleError} = require("../../shared/bluetooth.cjs")
const {traffic} = require("../logging/traffic.cjs")

class BluetoothRuntime extends AdvancedRuntime {
	constructor(options) {
		super(options)
		this.bluetoothHost = options.bluetoothHost
		this.onStatus = options.onStatus || (() => {})
		this.retryMs = 1000
		this.attempt = null
		this.stats.bluetoothConnected = false
		this.lastError = null
	}
	async start() {
		if (this.instance.kind !== "serial-ble") await super.start()
		this.scope.track(this.connect())
	}
	publish(error = null) {
		this.lastError = error
		this.onStatus(this.stats.bluetoothConnected ? "running" : "degraded", error)
	}
	async connect() {
		if (this.scope.stopping) return
		const attempt = {controller: new AbortController(), session: null, lost: null}
		attempt.serialReady = new Promise(resolve => { attempt.resolveSerial = resolve })
		this.attempt = attempt
		this.stats.remoteStatus = "connecting"
		try {
			attempt.session = await this.bluetoothHost.openSession({instanceId: this.instance.id, target: this.instance.bluetooth,
				signal: AbortSignal.any([this.scope.signal, attempt.controller.signal]),
				onData: data => this.receive(data, attempt),
				onError: error => { this.scope.track(this.lose(error, attempt)) }
			})
			if (this.scope.stopping || attempt.controller.signal.aborted) { await attempt.session.close(); return }
			if (this.instance.kind === "serial-ble") { await this.openSerial(attempt); attempt.resolveSerial(true) }
			if (this.scope.stopping || attempt.controller.signal.aborted) return
			this.stats.bluetoothConnected = true; this.stats.remoteStatus = "connected"; this.retryMs = 1000
			this.publish()
			this.log.info(this.instance.id, "Bluetooth connected", {deviceName: this.instance.bluetooth.deviceName})
		} catch (error) { await this.lose(error, attempt) }
	}
	async openSerial(attempt) {
		const peer = new EventEmitter()
		peer.kind = "ble"; peer.closed = false
		peer.onData = listener => { peer.on("data", listener); return () => peer.off("data", listener) }
		peer.onClose = listener => { peer.on("close", listener); return () => peer.off("close", listener) }
		peer.close = () => { if (peer.closed) return; peer.closed = true; peer.emit("close") }
		peer.fail = error => { peer.close(); this.scope.track(this.lose(error, attempt)) }
		peer.send = (data, _source, onResult) => {
			this.stats.receivedBytes += data.length
			this.scope.track(attempt.session.write(data).then(() => onResult?.(), error => { onResult?.(error); peer.fail(error) }))
		}
		attempt.serialPeer = peer
		this.serialSession = new SerialSession({target: this.instance.serial, peer, log: this.log, instanceId: this.instance.id, signal: attempt.controller.signal, raw: true, channel: this.instance.kind})
		await this.serialSession.start()
		this.stats.connected = true
	}
	async receive(data, attempt) {
		if (this.instance.kind === "serial-ble" && !await attempt.serialReady) return
		if (this.scope.stopping || this.attempt !== attempt || attempt.controller.signal.aborted) return
		this.stats.sentBytes += data.length
		if (attempt.serialPeer) { if (!attempt.serialPeer.closed) attempt.serialPeer.emit("data", data); return }
		const peer = this.activePeer
		const context = {channel: this.instance.kind, source: "ble", target: peer?.kind || "client", direction: "ble-to-client"}
		traffic(this.log, this.instance.id, context, data, "received")
		if (peer) peer.send(data, null, error => traffic(this.log, this.instance.id, context, data, error ? "failed" : "sent", error))
	}
	async acceptPeer(peer) {
		peer.on("error", error => this.log.warn(this.instance.id, "Forwarding client error", {message: error.message}))
		if (this.scope.stopping || !this.stats.bluetoothConnected || this.activePeer) { peer.close(1013, "Bluetooth is unavailable or busy"); return }
		const attempt = this.attempt
		this.activePeer = peer; this.stats.connected = true
		peer.onClose(() => this.scope.track(this.releasePeer(peer)))
		this.removePeerData = peer.onData(data => {
			if (this.scope.stopping || attempt.controller.signal.aborted || peer.closed) return
			this.stats.receivedBytes += data.length
			const context = {channel: this.instance.kind, source: peer.kind, target: "ble", direction: "client-to-ble"}
			traffic(this.log, this.instance.id, context, data, "received")
			this.scope.track(attempt.session.write(data).then(() => traffic(this.log, this.instance.id, context, data, "sent"), error => {
				traffic(this.log, this.instance.id, context, data, "failed", error)
				peer.fail(error); return this.lose(error, attempt)
			}))
		})
	}
	lose(error, attempt) {
		if (attempt.lost) return attempt.lost
		attempt.resolveSerial(false)
		attempt.controller.abort()
		this.stats.bluetoothConnected = false; this.stats.connected = false; this.stats.remoteStatus = "disconnected"
		this.activePeer?.close(1011, "Bluetooth disconnected"); attempt.serialPeer?.close()
		attempt.lost = (async () => {
			await attempt.session?.close()
			await this.serialSession?.close()
			this.serialSession = null
			if (this.scope.stopping || this.attempt !== attempt) return
			this.publish(error)
			this.log.warn(this.instance.id, "Bluetooth connection unavailable", {code: error.code, message: error.message})
			if (fatalBleError(error)) return
			this.retryTimer = setTimeout(() => { this.scope.track(this.connect()) }, this.retryMs)
			this.retryMs = Math.min(this.retryMs * 2, 30_000)
		})()
		return attempt.lost
	}
	stop() {
		clearTimeout(this.retryTimer)
		this.attempt?.resolveSerial(false)
		this.attempt?.controller.abort()
		this.attempt?.serialPeer?.close()
		return super.stop()
	}
}
module.exports = {BluetoothRuntime}
