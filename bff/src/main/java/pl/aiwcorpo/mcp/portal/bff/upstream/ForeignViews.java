package pl.aiwcorpo.mcp.portal.bff.upstream;

import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

import tools.jackson.databind.JsonNode;

/**
 * {@code ForeignServerView} of C5 (the add settings without the value of {@code discovery}, the identity of the
 * configuration pushed to the connector and what the connector last reported), checked as a closed object like the
 * other administration views. The shapes of the groups are those of {@code connector-config.schema.json}; what a rule
 * refuses (a reserved header name, a template with two credentials) was decided by the gateway when it stored them.
 */
final class ForeignViews {

    private static final Set<String> VIEW_FIELDS = Set.of("serverId", "system", "foreignUrl", "allowPlainHttp", "enabled", "auth",
            "discovery", "tools", "resources", "resourceTemplates", "prompts", "schemaLimits", "limits", "configId",
            "configRevision", "lastPushAt", "foreign", "catalog");
    private static final List<String> REQUIRED_FIELDS = List.of("serverId", "system", "foreignUrl", "allowPlainHttp", "enabled",
            "auth", "tools", "resources", "resourceTemplates", "prompts", "schemaLimits", "limits", "configId", "configRevision",
            "lastPushAt", "foreign", "catalog");
    private static final Set<String> FOREIGN_STATUSES = Set.of("ok", "address_refused", "unreachable", "tls_handshake_failed",
            "certificate_changed");
    private static final Set<String> CERTIFICATE_FIELDS = Set.of("fingerprint", "subject", "issuer", "sans", "notAfter",
            "validatesAsCa");
    private static final Set<String> CATALOG_STATUSES = Set.of("pending", "ready", "failed");
    private static final Pattern SERVER_URL = Pattern.compile("^https?://\\S{1,247}$");
    private static final Pattern CONFIG_ID = Pattern
            .compile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$");
    private static final long MAX_REVISION = 9007199254740991L;

    private ForeignViews() {
    }

    static JsonNode foreignServer(JsonNode node) {
        boolean fits = node != null && node.isObject() && RegistryData.onlyFields(node, VIEW_FIELDS)
                && REQUIRED_FIELDS.stream().allMatch(node::has)
                && ContractValues.isServerId(RegistryData.text(node.get("serverId")))
                && ContractValues.isSystemId(RegistryData.text(node.get("system")))
                && SERVER_URL.matcher(RegistryData.text(node.get("foreignUrl"))).matches()
                && node.get("allowPlainHttp").isBoolean() && node.get("enabled").isBoolean()
                && ForeignShapes.auth(node.get("auth"))
                && (!node.has("discovery") || ForeignShapes.discovery(node.get("discovery")))
                && ForeignShapes.tools(node.get("tools")) && ForeignShapes.resources(node.get("resources"))
                && ForeignShapes.resourceTemplates(node.get("resourceTemplates")) && ForeignShapes.prompts(node.get("prompts"))
                && ForeignShapes.schemaLimits(node.get("schemaLimits")) && ForeignShapes.limits(node.get("limits"))
                && CONFIG_ID.matcher(RegistryData.text(node.get("configId"))).matches()
                && node.get("configRevision").isIntegralNumber() && node.get("configRevision").asLong(-1) >= 0
                && node.get("configRevision").asLong(-1) <= MAX_REVISION
                && (node.get("lastPushAt").isNull() || ContractValues.isTimestamp(RegistryData.text(node.get("lastPushAt"))))
                && (node.get("foreign").isNull() || foreignLeg(node.get("foreign")))
                && (node.get("catalog").isNull() || catalog(node.get("catalog")));
        return fits ? RegistryData.neutralized(node) : null;
    }

    /** {@code ConnectorConfigAck.foreign}: what the connector saw on the leg to the foreign server. */
    private static boolean foreignLeg(JsonNode node) {
        return node.isObject() && RegistryData.onlyFields(node, Set.of("status", "checkedAt", "certificate"))
                && node.size() == 3 && FOREIGN_STATUSES.contains(RegistryData.text(node.get("status")))
                && ContractValues.isTimestamp(RegistryData.text(node.get("checkedAt")))
                && (node.get("certificate").isNull() || certificate(node.get("certificate")));
    }

    private static boolean certificate(JsonNode node) {
        return node.isObject() && RegistryData.onlyFields(node, CERTIFICATE_FIELDS) && node.size() == CERTIFICATE_FIELDS.size()
                && ContractValues.HASH.matcher(RegistryData.text(node.get("fingerprint"))).matches()
                && bounded(node.get("subject"), 1024) && bounded(node.get("issuer"), 1024)
                && node.get("sans").isArray() && node.get("sans").size() <= 100
                && node.get("sans").valueStream().allMatch(v -> v.isString() && bounded(v, 255))
                && ContractValues.isTimestamp(RegistryData.text(node.get("notAfter")))
                && node.get("validatesAsCa").isBoolean();
    }

    /** {@code ConnectorConfigAck.catalog}: the state of the connector's catalog and how many entries it left out. */
    private static boolean catalog(JsonNode node) {
        return node.isObject() && RegistryData.onlyFields(node, Set.of("status", "builtAt", "skipped")) && node.size() == 3
                && CATALOG_STATUSES.contains(RegistryData.text(node.get("status")))
                && (node.get("builtAt").isNull() || ContractValues.isTimestamp(RegistryData.text(node.get("builtAt"))))
                && node.get("skipped").isIntegralNumber() && node.get("skipped").asLong(-1) >= 0;
    }

    private static boolean bounded(JsonNode node, int max) {
        String text = RegistryData.text(node);
        return !text.isEmpty() && text.length() <= max;
    }
}
