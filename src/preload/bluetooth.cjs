const {ipcRenderer} = require("electron")
// Transfer DOM ports into the page; contextBridge cannot proxy MessagePorts.
ipcRenderer.on("bluetooth-host:session", (event, payload) => {
	window.postMessage({type: "cloudbridge-bluetooth-session", payload}, "*", event.ports)
})
