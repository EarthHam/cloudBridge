const DEFAULT_BLE_SERVICE_UUID = "0000fff0-0000-1000-8000-00805f9b34fb"
const normalizeBleServiceUuid = value => {
	const input = String(value || "").trim().toLowerCase()
	const compact = input.startsWith("0x") ? input.slice(2) : input
	if (/^[0-9a-f]{4}$/.test(compact)) return "0000" + compact + "-0000-1000-8000-00805f9b34fb"
	if (/^[0-9a-f]{8}$/.test(compact)) return compact + "-0000-1000-8000-00805f9b34fb"
	if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(input)) return input
	throw Object.assign(new Error("Invalid BLE service UUID"), {code: "BLE_SERVICE_UUID_INVALID"})
}
const isBleKind = kind => kind.endsWith("-ble")
const fatalBleError = error => ["BLE_PERMISSION_DENIED", "BLE_DEVICE_UNAVAILABLE", "BLE_SERVICE_NOT_FOUND", "BLE_SERIAL_CHARACTERISTIC_NOT_FOUND", "BLE_UNSUPPORTED", "BLE_SERVICE_UUID_INVALID"].includes(error?.code)
module.exports = {DEFAULT_BLE_SERVICE_UUID, normalizeBleServiceUuid, isBleKind, fatalBleError}
