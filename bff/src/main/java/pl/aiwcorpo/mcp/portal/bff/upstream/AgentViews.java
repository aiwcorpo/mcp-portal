package pl.aiwcorpo.mcp.portal.bff.upstream;

import java.util.Set;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.JsonNodeFactory;

/**
 * Checks the agents of the registry that C5 returns against the closed {@code AgentClient} schema before they reach the
 * browser, and writes the hidden characters of the free texts (owner, suspension reason) out as the other
 * administration views do. A view that does not fit is null: the caller treats it as a contract breach.
 */
public final class AgentViews {

    private static final Set<String> REQUIRED = Set.of("clientId", "serviceAccountSub", "ownerSub", "status", "maxRisk",
            "allowedGroups", "delegationAllowed", "createdBy", "createdAt");
    private static final Set<String> OPTIONAL = Set.of("keyRotatedAt", "suspendedBy", "suspendedAt", "suspendReason");
    private static final Set<String> STATUSES = Set.of("active", "suspended");
    /** An agent never has DESTRUCTIVE, so the answer cannot either. */
    private static final Set<String> RISKS = Set.of("READ_ONLY", "UPDATE");
    private static final int MAX_LIST = 1000;
    private static final int MAX_GROUPS = 100;

    private AgentViews() {
    }

    public static JsonNode agents(JsonNode list) {
        if (list == null || !list.isArray() || list.size() > MAX_LIST) {
            return null;
        }
        ArrayNode checked = JsonNodeFactory.instance.arrayNode();
        for (JsonNode element : list) {
            JsonNode shown = agent(element);
            if (shown == null) {
                return null;
            }
            checked.add(shown);
        }
        return checked;
    }

    public static JsonNode agent(JsonNode node) {
        if (node == null || !node.isObject()
                || !node.propertyNames().stream().allMatch(name -> REQUIRED.contains(name) || OPTIONAL.contains(name))
                || !REQUIRED.stream().allMatch(node::has)) {
            return null;
        }
        boolean fits = ContractValues.isAgentClientId(RegistryData.text(node.get("clientId")))
                && bounded(node.get("serviceAccountSub"), 255)
                && ContractValues.SERVICE_ACCOUNT_SUB.matcher(RegistryData.text(node.get("serviceAccountSub"))).matches()
                && bounded(node.get("ownerSub"), 255)
                && STATUSES.contains(RegistryData.text(node.get("status")))
                && RISKS.contains(RegistryData.text(node.get("maxRisk")))
                && groups(node.get("allowedGroups"))
                && node.get("delegationAllowed").isBoolean()
                && bounded(node.get("createdBy"), 255)
                && ContractValues.isTimestamp(RegistryData.text(node.get("createdAt")))
                && (!node.has("keyRotatedAt") || ContractValues.isTimestamp(RegistryData.text(node.get("keyRotatedAt"))))
                && (!node.has("suspendedBy") || bounded(node.get("suspendedBy"), 255))
                && (!node.has("suspendedAt") || ContractValues.isTimestamp(RegistryData.text(node.get("suspendedAt"))))
                && (!node.has("suspendReason") || bounded(node.get("suspendReason"), 200));
        return fits ? RegistryData.neutralized(node) : null;
    }

    private static boolean groups(JsonNode node) {
        return node != null && node.isArray() && node.size() <= MAX_GROUPS
                && node.valueStream().allMatch(g -> AdminViews.validGroup(RegistryData.text(g)))
                && node.valueStream().map(RegistryData::text).distinct().count() == node.size();
    }

    private static boolean bounded(JsonNode node, int max) {
        String text = RegistryData.text(node);
        return !text.isEmpty() && text.length() <= max;
    }
}
