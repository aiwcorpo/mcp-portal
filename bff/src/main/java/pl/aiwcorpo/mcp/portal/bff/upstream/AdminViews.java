package pl.aiwcorpo.mcp.portal.bff.upstream;

import java.util.Set;
import java.util.regex.Pattern;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.JsonNodeFactory;

/**
 * Checks what the administration operations of C5 and C4 return (servers, scope mapping, overrides, pending policies,
 * systems) against the closed schemas of the contract before it reaches the administrator's browser, and writes the
 * hidden characters of every text out (CC-121), as {@link RegistryData} does for tool definitions. Policy text, patterns
 * and override text are written by people or pipelines the administrator has not met. A view that does not fit is
 * null: the caller treats it as a contract breach, never as a partial answer. A client secret has no field in any view,
 * so one that the broker returned by mistake fails the closed schema and never gets to the browser.
 */
public final class AdminViews {

    private static final Set<String> SERVER_FIELDS = Set.of("serverId", "system", "internalUrl", "allowPlainHttp", "credential",
            "enabled", "adapter", "status", "lastCheckedAt", "lastError", "connection", "pendingConnection");
    /** Absent while they hold their default (R1 of the 9.0.0 package), so a server of 8.0.0 has none of them. */
    private static final Set<String> SERVER_OPTIONAL_FIELDS = Set.of("wellKnownLocation", "jwtHeader", "intermediary", "kind",
            "foreign");
    private static final Set<String> INTERMEDIARY_FIELDS = Set.of("credentialRef", "tokenUrl", "clientId", "scope", "audience",
            "resource", "lastTokenError");
    private static final Set<String> FOREIGN_FIELDS = Set.of("foreignUrl", "allowPlainHttp", "authMode");
    private static final Pattern HEADER_NAME = Pattern.compile("^[A-Za-z][A-Za-z0-9-]{0,63}$");
    private static final Pattern CREDENTIAL_REF = Pattern.compile("^[a-z][a-z0-9-]{0,62}$");
    private static final Set<String> SERVER_STATUSES = Set.of("pending_approval", "connected", "unreachable",
            "certificate_changed", "manifest_invalid");
    private static final Set<String> TLS_MODES = Set.of("ca", "pinned", "plain");
    private static final Set<String> CONNECTION_FIELDS = Set.of("tlsMode", "fingerprint", "subject", "issuer", "sans",
            "notAfter", "approvedBy", "approvedAt");
    private static final Set<String> PENDING_CONNECTION_FIELDS = Set.of("tlsMode", "fingerprint", "subject", "issuer", "sans",
            "notAfter", "validatesAsCa", "reason", "detectedAt");
    private static final Set<String> PENDING_CONNECTION_REASONS = Set.of("first_connection", "certificate_changed",
            "ca_validation_failed");
    private static final Set<String> CREDENTIAL_FIELDS = Set.of("required", "acceptedTypes", "type");
    private static final Set<String> OVERRIDE_FIELDS = Set.of("id", "target", "text", "setBy", "setAt");
    private static final Set<String> PENDING_POLICIES_FIELDS = Set.of("approvedHash", "approvedPolicies",
            "approvedResourceTypes", "pendingHash", "pendingPolicies", "pendingResourceTypes", "pendingVersion", "source");
    private static final Set<String> POLICIES_FIELDS = Set.of("namespace", "schema", "files");
    private static final Set<String> RESOURCE_TYPE_FIELDS = Set.of("type", "attributes", "parent", "parentAttribute",
            "idPattern", "scopePattern", "earlyScopeCheck", "classification");
    private static final Set<String> SYSTEM_FIELDS = Set.of("system", "displayName", "baseUrl", "adapter", "product", "revokeUrl",
            "timeout", "exchangeAudience", "userSecretScheme", "supportedTypes", "defaultType", "secretScheme", "oauth", "whoami", "serviceAccountKey");
    private static final Set<String> KEY_SUMMARY_FIELDS = Set.of("state", "expiresAt", "expired");
    private static final Set<String> KEY_STATES = Set.of("set", "missing", "unknown");
    private static final Set<String> KEY_STATUS_FIELDS = Set.of("system", "set", "kvVersion", "expiresAt", "expired",
            "updatedAt", "updatedBy");
    private static final Set<String> OAUTH_VIEW_FIELDS = Set.of("clientId", "authorizeUrl", "tokenUrl", "scopes",
            "clientSecretSet");
    private static final Set<String> USER_SECRET_SCHEMES = Set.of("Bearer", "Basic");
    private static final Set<String> CREDENTIAL_SCHEMES = Set.of("Bearer", "Basic", "Token", "ApiKey");
    private static final Pattern SERVER_URL = Pattern.compile("^https?://\\S+$");
    private static final int SERVER_URL_MAX = 255;
    private static final Pattern OVERRIDE_ID = Pattern.compile("^override-[a-z0-9][a-z0-9-]{0,54}$");
    private static final Pattern NAMESPACE = Pattern.compile("^[A-Z][A-Za-z0-9]{0,30}$");
    private static final Pattern FILE_NAME = Pattern.compile("^[a-z0-9][a-z0-9._-]{0,63}\\.cedar$");
    private static final Pattern ATTRIBUTE = Pattern.compile("^[a-z][A-Za-z0-9]*$");
    private static final Pattern REASON = Pattern.compile("^[a-z][a-z0-9_]*$");
    private static final int MAX_MAPPING_ENTRIES = 5000;
    private static final int MAX_SCOPES = 1000;

    private AdminViews() {
    }

    public static JsonNode servers(JsonNode list) {
        return list(list, AdminViews::server);
    }

    /** {@code ForeignServerView}, the answer of {@code getForeignServer} and {@code updateForeignServer}. */
    public static JsonNode foreignServer(JsonNode node) {
        return ForeignViews.foreignServer(node);
    }

    public static JsonNode server(JsonNode node) {
        boolean fits = node != null && node.isObject() && onlyServerFields(node)
                && SERVER_FIELDS.stream().allMatch(node::has)
                && ContractValues.isServerId(RegistryData.text(node.get("serverId")))
                && ContractValues.isSystemId(RegistryData.text(node.get("system")))
                && serverUrl(RegistryData.text(node.get("internalUrl")))
                && node.get("allowPlainHttp").isBoolean()
                && node.get("enabled").isBoolean() && node.get("adapter").isBoolean()
                && serverCredential(node.get("credential"))
                && SERVER_STATUSES.contains(RegistryData.text(node.get("status")))
                && (node.get("lastCheckedAt").isNull() || ContractValues.isTimestamp(RegistryData.text(node.get("lastCheckedAt"))))
                && (node.get("lastError").isNull() || REASON.matcher(RegistryData.text(node.get("lastError"))).matches()
                        && RegistryData.text(node.get("lastError")).length() <= 64)
                && (node.get("connection").isNull() || connection(node.get("connection"), false))
                && (node.get("pendingConnection").isNull() || connection(node.get("pendingConnection"), true))
                && serverOptions(node);
        return fits ? RegistryData.neutralized(node) : null;
    }

    private static boolean onlyServerFields(JsonNode node) {
        return node.propertyNames().stream().allMatch(name -> SERVER_FIELDS.contains(name) || SERVER_OPTIONAL_FIELDS.contains(name));
    }

    /** {@code kind} and {@code foreign} come together; the connection options are what C5 shows next to the address. */
    private static boolean serverOptions(JsonNode node) {
        boolean foreign = node.has("kind") && "foreign".equals(RegistryData.text(node.get("kind")));
        return (node.has("kind") == node.has("foreign")) && (!node.has("kind") || foreign && foreignSummary(node.get("foreign")))
                && (!node.has("wellKnownLocation")
                        || Set.of("origin", "path").contains(RegistryData.text(node.get("wellKnownLocation"))))
                && (!node.has("jwtHeader") || HEADER_NAME.matcher(RegistryData.text(node.get("jwtHeader"))).matches())
                && (!node.has("intermediary") || intermediary(node.get("intermediary")));
    }

    private static boolean serverUrl(String text) {
        return text.length() <= SERVER_URL_MAX && SERVER_URL.matcher(text).matches();
    }

    private static boolean foreignSummary(JsonNode node) {
        return node != null && node.isObject() && RegistryData.onlyFields(node, FOREIGN_FIELDS)
                && FOREIGN_FIELDS.stream().allMatch(node::has)
                && serverUrl(RegistryData.text(node.get("foreignUrl")))
                && node.get("allowPlainHttp").isBoolean()
                && ForeignShapes.AUTH_MODES.contains(RegistryData.text(node.get("authMode")));
    }

    private static boolean intermediary(JsonNode node) {
        if (node == null || !node.isObject() || !RegistryData.onlyFields(node, INTERMEDIARY_FIELDS)
                || !CREDENTIAL_REF.matcher(RegistryData.text(node.get("credentialRef"))).matches() || !node.has("lastTokenError")
                || !(node.get("lastTokenError").isNull()
                        || REASON.matcher(RegistryData.text(node.get("lastTokenError"))).matches()
                                && RegistryData.text(node.get("lastTokenError")).length() <= 64)) {
            return false;
        }
        return Set.of("tokenUrl", "clientId", "scope", "audience", "resource").stream()
                .allMatch(field -> !node.has(field) || node.get(field).isString());
    }

    /**
     * {@code ServerConnection} or, with {@code pending}, {@code PendingConnection}. The certificate fields are null for
     * {@code plain}; the fingerprint has the one form of CC-249.
     */
    private static boolean connection(JsonNode node, boolean pending) {
        Set<String> fields = pending ? PENDING_CONNECTION_FIELDS : CONNECTION_FIELDS;
        if (node == null || !node.isObject() || !RegistryData.onlyFields(node, fields) || !fields.stream().allMatch(node::has)
                || !TLS_MODES.contains(RegistryData.text(node.get("tlsMode")))
                || !(node.get("fingerprint").isNull() || ContractValues.HASH.matcher(RegistryData.text(node.get("fingerprint"))).matches())
                || !certificateName(node.get("subject")) || !certificateName(node.get("issuer"))
                || !(node.get("notAfter").isNull() || ContractValues.isTimestamp(RegistryData.text(node.get("notAfter"))))
                || !sans(node.get("sans"))) {
            return false;
        }
        if (pending) {
            return node.get("validatesAsCa").isBoolean()
                    && PENDING_CONNECTION_REASONS.contains(RegistryData.text(node.get("reason")))
                    && ContractValues.isTimestamp(RegistryData.text(node.get("detectedAt")));
        }
        return boundedText(node.get("approvedBy"), 255) && ContractValues.isTimestamp(RegistryData.text(node.get("approvedAt")));
    }

    private static boolean certificateName(JsonNode node) {
        return node != null && (node.isNull() || node.isString() && boundedText(node, 1024));
    }

    private static boolean sans(JsonNode node) {
        return node != null && node.isArray() && node.size() <= 100
                && node.valueStream().allMatch(v -> v.isString() && boundedText(v, 255));
    }

    /** Without accepted types (authentication mode none of a foreign server) there is no default type and nothing is required. */
    private static boolean serverCredential(JsonNode node) {
        if (node == null || !node.isObject() || !RegistryData.onlyFields(node, CREDENTIAL_FIELDS) || !node.has("required")
                || !node.get("required").isBoolean() || !node.has("acceptedTypes")) {
            return false;
        }
        JsonNode accepted = node.get("acceptedTypes");
        if (accepted.isArray() && accepted.isEmpty()) {
            return !node.has("type") && !node.get("required").asBoolean();
        }
        return credentialTypes(accepted) && BrokerData.CREDENTIAL_TYPES.contains(RegistryData.text(node.get("type")));
    }

    private static boolean credentialTypes(JsonNode node) {
        if (node == null || !node.isArray() || node.isEmpty()) {
            return false;
        }
        long distinct = node.valueStream().map(RegistryData::text).distinct().count();
        return distinct == node.size()
                && node.valueStream().allMatch(v -> BrokerData.CREDENTIAL_TYPES.contains(RegistryData.text(v)));
    }

    /** The whole mapping document; the entries are the contract's {@code ScopeMappingEntry}. */
    public static JsonNode scopeMapping(JsonNode node) {
        if (node == null || !node.isObject() || !RegistryData.onlyFields(node, Set.of("scopeMapping"))
                || node.get("scopeMapping") == null || !node.get("scopeMapping").isArray()
                || node.get("scopeMapping").size() > MAX_MAPPING_ENTRIES) {
            return null;
        }
        for (JsonNode entry : node.get("scopeMapping")) {
            if (!validMappingEntry(entry)) {
                return null;
            }
        }
        return RegistryData.neutralized(node);
    }

    private static boolean validMappingEntry(JsonNode entry) {
        if (entry == null || !entry.isObject() || !RegistryData.onlyFields(entry, Set.of("group", "scopes"))
                || !validGroup(RegistryData.text(entry.get("group")))
                || entry.get("scopes") == null || !entry.get("scopes").isArray() || entry.get("scopes").size() > MAX_SCOPES) {
            return false;
        }
        long distinct = entry.get("scopes").valueStream().map(RegistryData::text).distinct().count();
        return distinct == entry.get("scopes").size()
                && entry.get("scopes").valueStream().allMatch(s -> validScope(RegistryData.text(s)));
    }

    /** {@code GroupName} with its length limit. */
    public static boolean validGroup(String group) {
        return group.length() <= ContractValues.GROUP_NAME_MAX && ContractValues.GROUP_NAME.matcher(group).matches();
    }

    public static boolean validScope(String scope) {
        return scope.length() <= 1100 && ContractValues.RESOURCE_SCOPE_ID.matcher(scope).matches();
    }

    public static JsonNode overrides(JsonNode list) {
        return list(list, AdminViews::override);
    }

    public static JsonNode override(JsonNode node) {
        boolean fits = node != null && node.isObject() && RegistryData.onlyFields(node, OVERRIDE_FIELDS)
                && OVERRIDE_FIELDS.stream().allMatch(node::has)
                && OVERRIDE_ID.matcher(RegistryData.text(node.get("id"))).matches()
                && ContractValues.OVERRIDE_TARGET.matcher(RegistryData.text(node.get("target"))).matches()
                && boundedText(node.get("text"), 8000) && boundedText(node.get("setBy"), 255)
                && ContractValues.isTimestamp(RegistryData.text(node.get("setAt")));
        return fits ? RegistryData.neutralized(node) : null;
    }

    private static boolean boundedText(JsonNode node, int max) {
        String text = RegistryData.text(node);
        return !text.isEmpty() && text.length() <= max;
    }

    /** {@code PendingPolicies}: policies and the declarations of the resource types, approved next to pending (A5). */
    public static JsonNode pendingPolicies(JsonNode node) {
        if (node == null || !node.isObject() || !RegistryData.onlyFields(node, PENDING_POLICIES_FIELDS)
                || !PENDING_POLICIES_FIELDS.stream().allMatch(node::has)) {
            return null;
        }
        JsonNode approvedHash = node.get("approvedHash");
        boolean fits = (approvedHash.isNull() || RegistryData.hash(approvedHash))
                && (node.get("approvedPolicies").isNull() || policies(node.get("approvedPolicies")))
                && (node.get("approvedResourceTypes").isNull() || resourceTypes(node.get("approvedResourceTypes")))
                && RegistryData.hash(node.get("pendingHash"))
                && policies(node.get("pendingPolicies"))
                && resourceTypes(node.get("pendingResourceTypes"))
                && RegistryData.semver(node.get("pendingVersion"))
                && Set.of("manifest", "server").contains(RegistryData.text(node.get("source")));
        return fits ? RegistryData.neutralized(node) : null;
    }

    private static boolean policies(JsonNode node) {
        if (node == null || !node.isObject() || !RegistryData.onlyFields(node, POLICIES_FIELDS)
                || !POLICIES_FIELDS.stream().allMatch(node::has)
                || !NAMESPACE.matcher(RegistryData.text(node.get("namespace"))).matches()
                || RegistryData.text(node.get("schema")).isEmpty()
                || !node.get("files").isArray() || node.get("files").size() > 100) {
            return false;
        }
        for (JsonNode file : node.get("files")) {
            if (file == null || !file.isObject() || !RegistryData.onlyFields(file, Set.of("name", "text"))
                    || !FILE_NAME.matcher(RegistryData.text(file.get("name"))).matches()
                    || file.get("text") == null || !file.get("text").isString()) {
                return false;
            }
        }
        return true;
    }

    private static boolean resourceTypes(JsonNode node) {
        if (node == null || !node.isArray()) {
            return false;
        }
        for (JsonNode type : node) {
            if (type == null || !type.isObject() || !RegistryData.onlyFields(type, RESOURCE_TYPE_FIELDS)
                    || !ContractValues.RESOURCE_TYPE.matcher(RegistryData.text(type.get("type"))).matches()
                    || type.get("attributes") == null || !type.get("attributes").isArray()
                    || !type.get("attributes").valueStream().allMatch(a -> ATTRIBUTE.matcher(RegistryData.text(a)).matches())
                    || type.get("idPattern") == null || !type.get("idPattern").isString()
                    || type.has("parent") != type.has("parentAttribute")
                    || type.has("parent")
                            && !ContractValues.RESOURCE_TYPE.matcher(RegistryData.text(type.get("parent"))).matches()
                    || type.has("scopePattern") && !type.get("scopePattern").isString()
                    || type.has("earlyScopeCheck") && !type.get("earlyScopeCheck").isBoolean()
                    || type.has("classification") && !type.get("classification").isObject()) {
                return false;
            }
        }
        return true;
    }

    /** {@code ApprovedPolicies}: all three are null while nothing is approved. */
    public static JsonNode approvedPolicies(JsonNode node) {
        if (node == null || !node.isObject()
                || !RegistryData.onlyFields(node, Set.of("approvedHash", "approvedPolicies", "approvedResourceTypes"))
                || !node.has("approvedHash") || !node.has("approvedPolicies") || !node.has("approvedResourceTypes")) {
            return null;
        }
        boolean fits = (node.get("approvedHash").isNull() || RegistryData.hash(node.get("approvedHash")))
                && (node.get("approvedPolicies").isNull() || policies(node.get("approvedPolicies")))
                && (node.get("approvedResourceTypes").isNull() || resourceTypes(node.get("approvedResourceTypes")));
        return fits ? RegistryData.neutralized(node) : null;
    }

    /** {@code ApprovePoliciesResult}: the mapping entries that the approval makes invalid. */
    public static JsonNode approveResult(JsonNode node) {
        if (node == null || !node.isObject() || !RegistryData.onlyFields(node, Set.of("ignoredMappingEntries"))
                || node.get("ignoredMappingEntries") == null || !node.get("ignoredMappingEntries").isArray()) {
            return null;
        }
        for (JsonNode entry : node.get("ignoredMappingEntries")) {
            if (entry == null || !entry.isObject() || !RegistryData.onlyFields(entry, Set.of("group", "scope", "reason"))
                    || entry.get("group") == null || !entry.get("group").isString()
                    || entry.get("scope") == null || !entry.get("scope").isString()
                    || !REASON.matcher(RegistryData.text(entry.get("reason"))).matches()) {
                return null;
            }
        }
        return RegistryData.neutralized(node);
    }

    public static JsonNode systems(JsonNode list) {
        return list(list, AdminViews::system);
    }

    /** {@code SystemAdminView}; {@code oauth.clientSecretSet} says whether a secret exists, never what it is. */
    public static JsonNode system(JsonNode node) {
        boolean fits = node != null && node.isObject() && RegistryData.onlyFields(node, SYSTEM_FIELDS)
                && ContractValues.isSystemId(RegistryData.text(node.get("system")))
                && displayName(node.get("displayName"))
                && urlOrAbsent(node, "baseUrl", true)
                && ContractValues.SYSTEM_ADAPTERS.contains(RegistryData.text(node.get("adapter")))
                && (!node.has("product") || ContractValues.SYSTEM_PRODUCTS.contains(RegistryData.text(node.get("product"))))
                && urlOrAbsent(node, "revokeUrl", false)
                && (!node.has("timeout")
                        || ContractValues.SYSTEM_TIMEOUT.matcher(RegistryData.text(node.get("timeout"))).matches())
                && (!node.has("exchangeAudience") || boundedText(node.get("exchangeAudience"), 255))
                && (!node.has("userSecretScheme")
                        || USER_SECRET_SCHEMES.contains(RegistryData.text(node.get("userSecretScheme"))))
                && credentialTypes(node.get("supportedTypes"))
                && BrokerData.CREDENTIAL_TYPES.contains(RegistryData.text(node.get("defaultType")))
                && CREDENTIAL_SCHEMES.contains(RegistryData.text(node.get("secretScheme")))
                && (!node.has("oauth") || oauthView(node.get("oauth")))
                && (!node.has("serviceAccountKey") || keySummary(node.get("serviceAccountKey")))
                // Only a generic-rest system has one: the other adapters have their own check of a user secret (CC-247).
                && (!node.has("whoami") || "generic-rest".equals(RegistryData.text(node.get("adapter")))
                        && ContractValues.isWhoami(node.get("whoami")));
        return fits ? RegistryData.neutralized(node) : null;
    }

    /**
     * {@code ServiceAccountKeySummary} (CC-251): the state, and the expiry only for a key that exists. Nothing in it can
     * carry the key; a field the contract does not list makes the whole view unusable, as for the other fields.
     */
    private static boolean keySummary(JsonNode node) {
        if (!node.isObject() || !RegistryData.onlyFields(node, KEY_SUMMARY_FIELDS)
                || !KEY_STATES.contains(RegistryData.text(node.get("state")))) {
            return false;
        }
        boolean set = "set".equals(node.get("state").asString());
        return (!node.has("expiresAt") || set && ContractValues.isTimestamp(RegistryData.text(node.get("expiresAt"))))
                && (!node.has("expired") || set && node.get("expired").isBoolean());
    }

    /**
     * {@code ServiceAccountKeyStatus} (CC-251): what is known about the key, never the key. Only {@code system} and
     * {@code set} when there is no entry.
     */
    public static JsonNode serviceAccountKeyStatus(JsonNode node) {
        boolean fits = node != null && node.isObject() && RegistryData.onlyFields(node, KEY_STATUS_FIELDS)
                && ContractValues.isSystemId(RegistryData.text(node.get("system")))
                && node.has("set") && node.get("set").isBoolean()
                && (!node.has("kvVersion") || node.get("kvVersion").isIntegralNumber() && node.get("kvVersion").asLong() >= 1)
                && (!node.has("expiresAt") || ContractValues.isTimestamp(RegistryData.text(node.get("expiresAt"))))
                && (!node.has("expired") || node.get("expired").isBoolean())
                && (!node.has("updatedAt") || ContractValues.isTimestamp(RegistryData.text(node.get("updatedAt"))))
                && (!node.has("updatedBy") || !RegistryData.text(node.get("updatedBy")).isEmpty()
                        && RegistryData.text(node.get("updatedBy")).codePointCount(0, RegistryData.text(node.get("updatedBy")).length()) <= 255);
        return fits ? RegistryData.neutralized(node) : null;
    }

    /**
     * Always present in the view (the system id when the administrator gave none). A name with hidden characters is not
     * refused: it is shown with them written out, like every other text of the view, but it must still fit the length.
     */
    private static boolean displayName(JsonNode node) {
        String text = RegistryData.text(node);
        return !text.isEmpty() && text.codePointCount(0, text.length()) <= 64;
    }

    private static boolean urlOrAbsent(JsonNode node, String field, boolean required) {
        if (!node.has(field)) {
            return !required;
        }
        String value = RegistryData.text(node.get(field));
        // A broker in its dev profile may keep an http address, so only the shape of a URL is checked on the way out.
        return value.length() <= 255 && value.matches("^https?://\\S+$");
    }

    private static boolean oauthView(JsonNode oauth) {
        return oauth.isObject() && RegistryData.onlyFields(oauth, OAUTH_VIEW_FIELDS)
                && boundedText(oauth.get("clientId"), 255)
                && oauth.has("clientSecretSet") && oauth.get("clientSecretSet").isBoolean()
                && (!oauth.has("authorizeUrl") || oauth.get("authorizeUrl").isString())
                && (!oauth.has("tokenUrl") || oauth.get("tokenUrl").isString())
                && (!oauth.has("scopes") || oauth.get("scopes").isArray()
                        && oauth.get("scopes").valueStream().allMatch(JsonNode::isString));
    }

    private interface View {
        JsonNode check(JsonNode node);
    }

    private static JsonNode list(JsonNode list, View view) {
        if (list == null || !list.isArray()) {
            return null;
        }
        ArrayNode checked = JsonNodeFactory.instance.arrayNode();
        for (JsonNode element : list) {
            JsonNode shown = view.check(element);
            if (shown == null) {
                return null;
            }
            checked.add(shown);
        }
        return checked;
    }
}
