<template>
	<section>
		<header class="page-header"><div><div class="eyebrow">Diagnostics</div><h1>{{ $t("logs.title") }}</h1><p>{{ $t("logs.description") }}</p></div><div class="header-actions"><div class="button ghost" v-on:click="load">{{ $t("actions.refresh") }}</div><div class="button primary" v-on:click="exportBundle">{{ $t("logs.export") }}</div></div></header>
		<div v-if="exportedPath" class="success-box">{{ $t("logs.exported") }}: {{ exportedPath }}</div>
		<div v-if="error" class="error-box">{{ error }}</div>
		<div class="card log-list">
			<div v-for="entry in entries" v-bind:key="entry.id" v-bind:class="['log-row', `log-${entry.level}`]">
				<time>{{ formatTime(entry.timestamp) }}</time><span>{{ entry.level.toUpperCase() }}</span><strong>{{ entry.instanceId ? entry.instanceId.slice(0, 8) : "APP" }}</strong><div class="log-content"><p>{{ entry.message }}</p><template v-if="entry.details?.hex !== undefined"><p>{{ entry.details.source }} → {{ entry.details.target }} · {{ entry.details.bytes }} {{ $t("logs.bytes") }} · {{ $t("logs." + entry.details.status) }}</p><details><summary>{{ $t("logs.details") }}</summary><pre>HEX: {{ entry.details.hex }}</pre><pre>{{ $t("logs.text") }}: {{ entry.details.text }}</pre><p v-if="entry.details.message">{{ entry.details.message }}</p></details></template><pre v-else-if="entry.details">{{ JSON.stringify(entry.details, null, 2) }}</pre></div>
			</div>
			<div v-if="!entries.length" class="empty-state compact">{{ $t("logs.empty") }}</div>
		</div>
	</section>
</template>

<script>
export default {
	name: "LogsPage",
	data() { return {entries: [], entrySizes: [], totalBytes: 0, exportedPath: "", unsubscribe: null, error: ""} },
	created() { this.load(); this.unsubscribe = window.bridgeAPI.events.onLogEntry(entry => this.append(entry)) },
	beforeUnmount() { if (this.unsubscribe) this.unsubscribe() },
	methods: {
		async load() { try { const entries = await window.bridgeAPI.logs.list(500); this.entries = []; this.entrySizes = []; this.totalBytes = 0; entries.forEach(entry => this.append(entry)) } catch (error) { this.error = error.message } },
		append(entry) {
			this.entries.push(entry); const size = JSON.stringify(entry).length * 2; this.entrySizes.push(size); this.totalBytes += size
			while (this.entries.length && (this.entries.length > 500 || this.totalBytes > 8 * 1024 * 1024)) { this.entries.shift(); this.totalBytes -= this.entrySizes.shift() }
		},
		formatTime(value) { return new Date(value).toLocaleTimeString() },
		async exportBundle() { try { this.exportedPath = await window.bridgeAPI.logs.exportSupportBundle() || "" } catch (error) { this.error = error.message } }
	}
}
</script>
