<template>
	<div class="bluetooth-fields">
		<label><span>{{ $t("bluetooth.serviceUuid") }}</span><input v-model.trim="serviceUuid" v-bind:disabled="scanning" required></label>
		<label><span>{{ $t("bluetooth.writeChunkBytes") }}</span><input v-model.number="writeChunkBytes" type="number" min="1" max="512" required></label>
		<p>{{ $t("bluetooth.help") }}</p>
		<p v-if="modelValue.deviceId" class="bluetooth-selected">{{ modelValue.deviceName || $t("bluetooth.unnamed") }} · {{ modelValue.deviceId }}</p>
		<p v-else class="warning">{{ $t("bluetooth.selectRequired") }}</p>
		<div v-if="error" class="error-box">{{ error }}</div>
		<div class="header-actions"><div class="button ghost" v-bind:class="{disabled: scanning}" v-on:click="scan">{{ $t("bluetooth.scan") }}</div><div v-if="scanning" class="button ghost" v-on:click="cancel">{{ $t("actions.cancel") }}</div></div>
		<div v-if="scanning" class="bluetooth-devices">
			<p>{{ $t("bluetooth.scanning") }}</p>
			<div v-for="device in devices" v-bind:key="device.deviceId" class="button ghost bluetooth-device" v-on:click="select(device.deviceId)">{{ device.deviceName || $t("bluetooth.unnamed") }} · {{ device.deviceId }}</div>
		</div>
	</div>
</template>

<script>
export default {
	name: "BluetoothFields",
	props: {modelValue: {type: Object, required: true}},
	emits: ["update:modelValue"],
	data() { return {scanning: false, devices: [], requestId: "", error: "", unsubscribe: null, disposed: false} },
	computed: {
		serviceUuid: {
			get() { return this.modelValue.serviceUuid },
			set(value) { this.update({serviceUuid: value, deviceId: "", selectionId: "", deviceName: ""}) }
		},
		writeChunkBytes: {get() { return this.modelValue.writeChunkBytes }, set(value) { this.update({writeChunkBytes: value}) }}
	},
	created() {
		this.unsubscribe = window.bridgeAPI.bluetooth.onDevices(payload => {
			if (!this.scanning) return
			this.requestId = payload.requestId; this.devices = payload.devices
		})
	},
	beforeUnmount() { this.disposed = true; this.unsubscribe?.(); if (this.scanning) this.cancel() },
	methods: {
		update(patch) { this.$emit("update:modelValue", {...this.modelValue, ...patch}) },
		message(error) { const key = "bluetooth.errors." + error.code; return this.$te(key) ? this.$t(key) : error.message },
		async scan() {
			if (this.scanning) return
			this.scanning = true; this.devices = []; this.error = ""; this.requestId = ""
			try {
				const result = await window.bridgeAPI.bluetooth.scan(this.serviceUuid)
				if (!this.disposed) this.update(result)
			} catch (error) { if (!this.disposed && !["SESSION_CANCELLED", "BLE_SELECTION_CANCELLED"].includes(error.code)) this.error = this.message(error) }
			finally { this.scanning = false }
		},
		async select(deviceId) { try { await window.bridgeAPI.bluetooth.select(this.requestId, deviceId) } catch (error) { this.error = this.message(error) } },
		async cancel() { try { await window.bridgeAPI.bluetooth.cancel(this.requestId) } catch (error) { if (!this.disposed) this.error = this.message(error) } }
	}
}
</script>
