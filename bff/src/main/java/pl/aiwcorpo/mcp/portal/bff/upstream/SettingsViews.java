package pl.aiwcorpo.mcp.portal.bff.upstream;

import java.util.Set;

import tools.jackson.databind.JsonNode;

/**
 * Checks the answers about the security settings, the confirmation level of a user and the marks of tools that always
 * need a code against the closed schemas of the contract before they reach the browser. A view that does not fit is null:
 * the caller treats it as a contract breach, never as a partial answer.
 */
public final class SettingsViews {

    public static final Set<String> LEVELS = Set.of("none", "destructive", "writes");
    private static final Set<String> SETTINGS_FIELDS = Set.of("adminMfaMaxAge", "confirmationFloor", "confirmationDefault",
            "confirmationUserChoice", "requireMfaForAllApprovals", "autoAcceptDescriptionChanges");
    private static final Set<String> BOOLEAN_FIELDS = Set.of("confirmationUserChoice", "requireMfaForAllApprovals",
            "autoAcceptDescriptionChanges");
    private static final Set<String> BOUNDS_FIELDS = Set.of("adminMfaMaxAge", "confirmationFloorMinimum",
            "confirmationUserChoiceAllowed", "autoAcceptDescriptionChangesAllowed");
    private static final int WINDOW_LOWEST = 300;
    private static final int WINDOW_HIGHEST = 900;

    private SettingsViews() {
    }

    /** {@code SecuritySettingsView}: the six settings, their bounds and, only in dev mode, {@code adminMfaOff: true}. */
    public static JsonNode securitySettings(JsonNode node) {
        if (node == null || !node.isObject()) {
            return null;
        }
        boolean fits = node.propertyNames().stream().allMatch(name -> SETTINGS_FIELDS.contains(name)
                || "bounds".equals(name) || "adminMfaOff".equals(name))
                && SETTINGS_FIELDS.stream().allMatch(node::has) && node.has("bounds")
                && windowSeconds(node.get("adminMfaMaxAge"))
                && level(node.get("confirmationFloor")) && level(node.get("confirmationDefault"))
                && BOOLEAN_FIELDS.stream().allMatch(name -> node.get(name).isBoolean())
                && (!node.has("adminMfaOff") || node.get("adminMfaOff").isBoolean() && node.get("adminMfaOff").asBoolean())
                && bounds(node.get("bounds"));
        return fits ? node : null;
    }

    private static boolean bounds(JsonNode bounds) {
        if (bounds == null || !bounds.isObject() || !bounds.propertyNames().stream().allMatch(BOUNDS_FIELDS::contains)
                || !BOUNDS_FIELDS.stream().allMatch(bounds::has)) {
            return false;
        }
        JsonNode window = bounds.get("adminMfaMaxAge");
        return window.isObject() && window.size() == 2 && window.has("min") && window.has("max")
                && window.get("min").isInt() && window.get("min").asInt() == WINDOW_LOWEST
                && windowSeconds(window.get("max"))
                && level(bounds.get("confirmationFloorMinimum"))
                && bounds.get("confirmationUserChoiceAllowed").isBoolean()
                && bounds.get("autoAcceptDescriptionChangesAllowed").isBoolean();
    }

    private static boolean windowSeconds(JsonNode value) {
        return value != null && value.isInt() && value.asInt() >= WINDOW_LOWEST && value.asInt() <= WINDOW_HIGHEST;
    }

    private static boolean level(JsonNode value) {
        return LEVELS.contains(RegistryData.text(value));
    }

    /** {@code ConfirmationLevelView}. */
    public static JsonNode confirmationLevel(JsonNode node) {
        boolean fits = node != null && node.isObject()
                && Set.of("floor", "default", "userChoice", "userLevel", "effectiveLevel").equals(Set.copyOf(node.propertyNames()))
                && level(node.get("floor")) && level(node.get("default")) && level(node.get("effectiveLevel"))
                && node.get("userChoice").isBoolean()
                && (node.get("userLevel").isNull() || level(node.get("userLevel")));
        return fits ? node : null;
    }

    /** {@code AlwaysConfirmList}: marks in server and tool order; {@code registered} is there only as {@code false}. */
    public static JsonNode alwaysConfirmList(JsonNode node) {
        if (node == null || !node.isObject() || node.size() != 1 || node.get("marks") == null || !node.get("marks").isArray()) {
            return null;
        }
        for (JsonNode mark : node.get("marks")) {
            boolean fits = mark.isObject() && mark.propertyNames().stream()
                    .allMatch(name -> Set.of("serverId", "tool", "registered").contains(name))
                    && ContractValues.isServerId(RegistryData.text(mark.get("serverId")))
                    && RegistryData.TOOL_NAME.matcher(RegistryData.text(mark.get("tool"))).matches()
                    && RegistryData.text(mark.get("tool")).length() <= 64
                    && (!mark.has("registered") || mark.get("registered").isBoolean() && !mark.get("registered").asBoolean());
            if (!fits) {
                return null;
            }
        }
        return node;
    }
}
