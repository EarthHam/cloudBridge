import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {describe, expect, it} from "vitest"
import logs from "../../src/main/logging/LogService.cjs"
import trafficModule from "../../src/main/logging/traffic.cjs"

describe("communication data logging", () => {
	it("round trips binary bytes, escapes text, persists IDs and keeps complete details", async () => {
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-traffic-"))
		try {
			const log = new logs.LogService({directory}); await log.load()
			const data = Buffer.from([0, 255, 13, 10, 34, 92, 65])
			trafficModule.traffic(log, "instance", {channel: "radio", source: "tcp", target: "serial", direction: "client-to-target"}, data, "received")
			await log.writeQueue
			const entry = log.list()[0]
			expect(Buffer.from(entry.details.hex.replaceAll(" ", ""), "hex")).toEqual(data)
			expect(JSON.parse('"' + entry.details.text + '"')).toBe(data.toString("utf8"))
			expect(entry.id).toBeTruthy()
			const restored = new logs.LogService({directory}); await restored.load()
			expect(restored.list()).toEqual(log.list())
		} finally { await fs.rm(directory, {recursive: true, force: true}) }
	})
	it("evicts old entries by total byte budget without truncating retained payloads", async () => {
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-log-limit-"))
		try {
			const log = new logs.LogService({directory, maxBytes: 1800}); await log.load()
			for (let i = 0; i < 20; i++) trafficModule.traffic(log, "instance", {channel: "test", source: "a", target: "b"}, Buffer.alloc(100, i), "sent")
			await log.writeQueue
			expect(log.totalBytes).toBeLessThanOrEqual(1800)
			expect(log.entries.length).toBeGreaterThan(0)
			expect(log.entries.length).toBeLessThan(20)
			expect(Buffer.from(log.entries.at(-1).details.hex.replaceAll(" ", ""), "hex")).toEqual(Buffer.alloc(100, 19))
			expect(Buffer.byteLength(await fs.readFile(log.filePath, "utf8"))).toBeLessThanOrEqual(1800)
		} finally { await fs.rm(directory, {recursive: true, force: true}) }
	})
	it("assigns stable unique IDs to legacy entries without IDs", async () => {
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-legacy-logs-"))
		try {
			await fs.writeFile(path.join(directory, "bridge.log"), '{"timestamp":"same","message":"a"}\n{"timestamp":"same","message":"b"}\n')
			const log = new logs.LogService({directory}); await log.load()
			expect(new Set(log.list().map(entry => entry.id)).size).toBe(2)
			expect(log.list().map(entry => entry.id)).toEqual(log.list().map(entry => entry.id))
		} finally { await fs.rm(directory, {recursive: true, force: true}) }
	})
})
