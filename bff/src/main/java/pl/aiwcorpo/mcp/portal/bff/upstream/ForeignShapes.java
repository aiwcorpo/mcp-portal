package pl.aiwcorpo.mcp.portal.bff.upstream;

import java.util.Set;
import java.util.regex.Pattern;

import tools.jackson.databind.JsonNode;

/**
 * The groups of settings of a foreign server as {@code connector-config.schema.json} shapes them: {@code ForeignAuth},
 * the selections of tools, resources, resource templates and prompts, the schema limits and the limits. One definition
 * for the administrator's request and for the view that comes back, so the portal never accepts what it would then
 * refuse to show. The rules on top of the shape (a reserved header name, a template with two credentials, a pattern
 * outside the grammar) are the gateway's {@code 422}.
 */
public final class ForeignShapes {

    public static final Set<String> AUTH_MODES = Set.of("user-secret", "service-account", "token-exchange", "none");

    private static final Set<String> AUTH_FIELDS = Set.of("mode", "header", "noneAcknowledged", "noneAgentsAllowed");
    private static final Set<String> HEADER_FIELDS = Set.of("name", "template");
    private static final Set<String> DISCOVERY_FIELDS = Set.of("headerName", "credentialRef");
    private static final Set<String> SCHEMA_LIMITS = Set.of("stringMaxLength", "stringMaxLengthByProperty", "arrayMaxItems",
            "numberMinimum", "numberMaximum", "descriptionMaxLength", "propertyDescriptionMaxLength", "enumValueMaxLength",
            "schemaMaxNodes");
    private static final Set<String> LIMITS = Set.of("maxConcurrentCalls", "requestTimeoutMs", "maxResponseBytes", "maxResultChars");
    private static final Pattern HEADER_NAME = Pattern.compile("^[A-Za-z][A-Za-z0-9-]{0,63}$");
    private static final Pattern HEADER_TEMPLATE = Pattern.compile("^[ -~]{1,256}$");
    private static final Pattern CREDENTIAL_REF = Pattern.compile("^[a-z][a-z0-9-]{0,62}$");
    private static final Pattern STRIP_PREFIX = Pattern.compile("^[A-Za-z0-9_-]{0,32}$");
    private static final Pattern VARIABLE_PATTERN = Pattern.compile("^\\^.+\\$$");

    private ForeignShapes() {
    }

    public static boolean auth(JsonNode node) {
        if (node == null || !node.isObject() || !RegistryData.onlyFields(node, AUTH_FIELDS)
                || !AUTH_MODES.contains(RegistryData.text(node.get("mode")))) {
            return false;
        }
        if (node.has("header")) {
            JsonNode header = node.get("header");
            if (!header.isObject() || !RegistryData.onlyFields(header, HEADER_FIELDS)
                    || !HEADER_NAME.matcher(RegistryData.text(header.get("name"))).matches()
                    || !HEADER_TEMPLATE.matcher(RegistryData.text(header.get("template"))).matches()) {
                return false;
            }
        }
        return (!node.has("noneAcknowledged") || node.get("noneAcknowledged").isBoolean())
                && (!node.has("noneAgentsAllowed") || node.get("noneAgentsAllowed").isBoolean());
    }

    public static boolean discovery(JsonNode node) {
        return node != null && node.isObject() && node.size() == 2 && RegistryData.onlyFields(node, DISCOVERY_FIELDS)
                && HEADER_NAME.matcher(RegistryData.text(node.get("headerName"))).matches()
                && CREDENTIAL_REF.matcher(RegistryData.text(node.get("credentialRef"))).matches();
    }

    public static boolean tools(JsonNode node) {
        return inclusion(node, Set.of("include", "stripPrefix"))
                && (!node.has("stripPrefix") || STRIP_PREFIX.matcher(RegistryData.text(node.get("stripPrefix"))).matches());
    }

    /** An object of the given fields in which {@code include}, when present, is a list of at most 200 distinct names. */
    private static boolean inclusion(JsonNode node, Set<String> fields) {
        if (node == null || !node.isObject() || !RegistryData.onlyFields(node, fields)) {
            return false;
        }
        JsonNode include = node.get("include");
        return include == null || include.isArray() && include.size() <= 200
                && include.valueStream().allMatch(v -> v.isString() && !v.asString().isEmpty() && v.asString().length() <= 128)
                && include.valueStream().map(JsonNode::asString).distinct().count() == include.size();
    }

    public static boolean resources(JsonNode node) {
        return inclusion(node, Set.of("include"));
    }

    public static boolean resourceTemplates(JsonNode node) {
        return templates(node, "variables");
    }

    public static boolean prompts(JsonNode node) {
        return templates(node, "arguments");
    }

    public static boolean schemaLimits(JsonNode node) {
        return integers(node, SCHEMA_LIMITS);
    }

    public static boolean limits(JsonNode node) {
        return integers(node, LIMITS);
    }

    /** Resource templates ({@code variables}) and prompts ({@code arguments}): name to name to pattern and length. */
    private static boolean templates(JsonNode node, String table) {
        if (!inclusion(node, Set.of("include", table))) {
            return false;
        }
        JsonNode rows = node.get(table);
        if (rows == null) {
            return true;
        }
        if (!rows.isObject() || rows.size() > 100) {
            return false;
        }
        return rows.properties().stream().allMatch(row -> row.getKey().length() <= 128 && row.getValue().isObject()
                && row.getValue().size() <= 100 && row.getValue().properties().stream()
                        .allMatch(entry -> entry.getKey().length() <= 128 && variable(entry.getValue())));
    }

    private static boolean variable(JsonNode node) {
        String pattern = RegistryData.text(node.get("pattern"));
        return node.isObject() && node.size() == 2 && VARIABLE_PATTERN.matcher(pattern).matches() && pattern.length() <= 512
                && node.has("maxLength") && node.get("maxLength").isIntegralNumber()
                && node.get("maxLength").asLong(0) >= 1 && node.get("maxLength").asLong(0) <= 4096;
    }

    /** An object of integers under the given names; {@code stringMaxLengthByProperty} is a table of integers. */
    private static boolean integers(JsonNode node, Set<String> fields) {
        if (node == null || !node.isObject() || !RegistryData.onlyFields(node, fields)) {
            return false;
        }
        return node.properties().stream().allMatch(entry -> "stringMaxLengthByProperty".equals(entry.getKey())
                ? propertyLimits(entry.getValue()) : entry.getValue().isIntegralNumber());
    }

    private static boolean propertyLimits(JsonNode node) {
        return node.isObject() && node.size() <= 64 && node.properties().stream()
                .allMatch(entry -> entry.getKey().length() <= 128 && entry.getValue().isIntegralNumber());
    }
}
