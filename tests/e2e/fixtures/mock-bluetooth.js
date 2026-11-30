(() => {
	const handlers = new Map(), notifications = new Map()
	window.mockWrites = []
	window.mockHang = false
	const characteristic = {
		properties: {notify: true, writeWithoutResponse: true},
		addEventListener: (name, fn) => notifications.set(name, fn),
		removeEventListener: name => notifications.delete(name),
		startNotifications: async () => {},
		writeValueWithoutResponse: async bytes => { window.mockWrites.push(Array.from(bytes)) }
	}
	const gatt = {
		connected: false,
		connect: async () => { if (window.mockHang) return new Promise(() => {}); gatt.connected = true; return gatt },
		disconnect: () => { gatt.connected = false },
		getPrimaryService: async () => ({getCharacteristics: async () => [characteristic]})
	}
	const device = {id: "web-radio", name: "Mock Radio", gatt, addEventListener: (name, fn) => handlers.set(name, fn), removeEventListener: name => handlers.delete(name)}
	window.mockNotify = bytes => notifications.get("characteristicvaluechanged")?.({target: {value: new DataView(Uint8Array.from(bytes).buffer)}})
	window.mockDisconnect = () => { gatt.connected = false; handlers.get("gattserverdisconnected")?.() }
	window.bluetoothEngine.bluetooth = {
		getDevices: async () => [],
		requestDevice: async () => new Promise((resolve, reject) => { window.mockSelect = allowed => { window.mockSelect = null; allowed ? resolve(device) : reject(Object.assign(new Error("cancelled"), {name: "NotFoundError"})) } })
	}
})()
