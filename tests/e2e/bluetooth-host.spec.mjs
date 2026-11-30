import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {fileURLToPath} from "node:url"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import electronPath from "electron"
import {expect, test} from "@playwright/test"
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

test("runs BLE binary IPC, restores the saved device and cancels initialization in real Electron", async () => {
	const userData = await fs.mkdtemp(path.join(os.tmpdir(), "cloudbridge-bluetooth-e2e-"))
	try {
		const {stdout} = await promisify(execFile)(electronPath, [path.join(projectRoot, "tests/e2e/fixtures/bluetooth-host.cjs")], {cwd: projectRoot, env: {...process.env, CLOUD_BRIDGE_USER_DATA: userData}, timeout: 30_000})
		const result = stdout.trim().split("\n").map(line => { try { return JSON.parse(line) } catch { return null } }).find(item => item?.bluetoothSmoke)
		expect(result).toEqual({bluetoothSmoke: "passed", binaryRoundTrip: true, restored: true, cancelled: true, sessions: 0})
	} finally { await fs.rm(userData, {recursive: true, force: true}) }
})
