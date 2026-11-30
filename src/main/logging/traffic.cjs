const traffic = (log, instanceId, context, data, status, error) => {
	const bytes = Buffer.from(data)
	const details = {...context, status, bytes: bytes.length, hex: bytes.toString("hex").match(/.{2}/g)?.join(" ").toUpperCase() || "", text: JSON.stringify(bytes.toString("utf8")).slice(1, -1)}
	if (error) details.message = error.message
	log[error ? "warn" : "info"](instanceId, "Communication data", details)
}
module.exports = {traffic}
