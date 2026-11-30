const fs = require("node:fs/promises")
const path = require("node:path")
const {randomUUID} = require("node:crypto")

class LogService {
	constructor({directory, maxEntries = 2000, maxBytes = 8 * 1024 * 1024}) {
		this.directory = directory
		this.filePath = path.join(directory, "bridge.log")
		this.maxEntries = maxEntries
		this.maxBytes = maxBytes
		this.entrySizes = []
		this.totalBytes = 0
		this.entries = []
		this.listeners = new Set()
		this.writeQueue = Promise.resolve()
		this.flushing = false
		this.dirty = false
	}
	async load() {
		await fs.mkdir(this.directory, {recursive: true})
		try {
			const content = await fs.readFile(this.filePath, "utf8")
			this.entries = content.trim().split("\n").filter(Boolean).slice(-this.maxEntries).map(line => {
				try { return JSON.parse(line) } catch { return null }
			}).filter(Boolean).map(entry => ({...entry, id: entry.id || randomUUID()}))
			this.entrySizes = this.entries.map(entry => Buffer.byteLength(JSON.stringify(entry)) + 1)
			this.totalBytes = this.entrySizes.reduce((sum, size) => sum + size, 0)
			this.trim()
		} catch (error) {
			if (error.code !== "ENOENT") throw error
		}
	}
	info(instanceId, message, details) { return this.write("info", instanceId, message, details) }
	warn(instanceId, message, details) { return this.write("warn", instanceId, message, details) }
	error(instanceId, message, details) { return this.write("error", instanceId, message, details) }
	write(level, instanceId, message, details = null) {
		const entry = {id: randomUUID(), timestamp: new Date().toISOString(), level, instanceId: instanceId || null, message: String(message), ...(details ? {details: this.sanitize(details)} : {})}
		this.entries.push(entry)
		const size = Buffer.byteLength(JSON.stringify(entry)) + 1
		this.entrySizes.push(size)
		this.totalBytes += size
		this.trim()
		this.dirty = true
		this.scheduleFlush()
		this.listeners.forEach(listener => listener(entry))
		return entry
	}
	trim() {
		while (this.entries.length && (this.entries.length > this.maxEntries || this.totalBytes > this.maxBytes)) {
			this.entries.shift(); this.totalBytes -= this.entrySizes.shift()
		}
	}
	scheduleFlush() {
		if (this.flushing) return
		this.flushing = true
		this.writeQueue = this.flush().finally(() => { this.flushing = false; if (this.dirty) this.scheduleFlush() })
	}
	async flush() {
		while (this.dirty) {
			this.dirty = false
			const content = `${this.entries.map(item => JSON.stringify(item)).join("\n")}\n`
			try { await fs.writeFile(this.filePath, content, {encoding: "utf8", mode: 0o600}) } catch { /* Logging must not interrupt forwarding. */ }
		}
	}
	sanitize(value) {
		if (!value || typeof value !== "object") return value
		const copy = Array.isArray(value) ? [] : {}
		Object.entries(value).forEach(([key, item]) => { copy[key] = /secret|privateKey|password/i.test(key) ? "[REDACTED]" : this.sanitize(item) })
		return copy
	}
	list(limit = 300) { return structuredClone(this.entries.slice(-Math.max(1, Math.min(limit, 1000)))) }
	onEntry(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
}

module.exports = {LogService}
