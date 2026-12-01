package pl.aiwcorpo.mcp.portal.bff.admin;

import java.util.Set;
import java.util.regex.Pattern;

import pl.aiwcorpo.mcp.portal.bff.upstream.ForeignShapes;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * {@code ForeignServerAddRequest} and {@code ForeignServerPatch}, checked for shape as {@link AdminInput} checks the others:
 * a closed set of fields and the groups of {@code connector-config.schema.json}. A body that does not fit is {@code null}
 * (the plain 400). The system id is checked without the reserved list, because the gateway answers a reserved one with
 * its own {@code 422 system_reserved}; the address rules (a loopback or the connector itself, plain http, the
 * discovery file bound to another address) and the rules on a header name or a template are the gateway's {@code 422}.
 */
final class ForeignInput {

    private static final Set<String> ADD_FIELDS = Set.of("system", "foreignUrl", "allowPlainHttp", "auth", "discovery", "tools",
            "resources", "resourceTemplates", "prompts", "schemaLimits", "limits", "adoptServer");
    private static final Set<String> PATCH_FIELDS = Set.of("enabled", "auth", "discovery", "tools", "resources",
            "resourceTemplates", "prompts", "schemaLimits", "limits");
    private static final Pattern SYSTEM = Pattern.compile("^[a-z][a-z0-9]{1,30}$");
    private static final int FOREIGN_URL_MAX = 255;
    private static final Pattern FOREIGN_URL = Pattern.compile("^https?://[!-~]+$");

    private ForeignInput() {
    }

    static JsonNode add(byte[] raw) {
        ObjectNode in = AdminInput.object(raw);
        if (in == null || !in.propertyNames().stream().allMatch(ADD_FIELDS::contains) || !in.has("auth")
                || !in.path("system").isString() || !SYSTEM.matcher(in.get("system").asString()).matches()
                || !in.path("foreignUrl").isString() || in.get("foreignUrl").asString().length() > FOREIGN_URL_MAX
                || !FOREIGN_URL.matcher(in.get("foreignUrl").asString()).matches()
                || in.get("foreignUrl").asString().indexOf('?') >= 0 || in.get("foreignUrl").asString().indexOf('#') >= 0
                || in.has("allowPlainHttp") && !in.get("allowPlainHttp").isBoolean()
                || in.has("adoptServer") && !in.get("adoptServer").isBoolean()) {
            return null;
        }
        return settings(in, false) ? in : null;
    }

    static JsonNode patch(byte[] raw) {
        ObjectNode in = AdminInput.object(raw);
        if (in == null || in.isEmpty() || !in.propertyNames().stream().allMatch(PATCH_FIELDS::contains)
                || in.has("enabled") && !in.get("enabled").isBoolean()) {
            return null;
        }
        return settings(in, true) ? in : null;
    }

    /** The groups of settings both bodies share; {@code discovery: null} removes the header and only a patch may say it. */
    private static boolean settings(ObjectNode in, boolean nullDiscovery) {
        return (!in.has("auth") || ForeignShapes.auth(in.get("auth")))
                && (!in.has("discovery") || nullDiscovery && in.get("discovery").isNull()
                        || ForeignShapes.discovery(in.get("discovery")))
                && (!in.has("tools") || ForeignShapes.tools(in.get("tools")))
                && (!in.has("resources") || ForeignShapes.resources(in.get("resources")))
                && (!in.has("resourceTemplates") || ForeignShapes.resourceTemplates(in.get("resourceTemplates")))
                && (!in.has("prompts") || ForeignShapes.prompts(in.get("prompts")))
                && (!in.has("schemaLimits") || ForeignShapes.schemaLimits(in.get("schemaLimits")))
                && (!in.has("limits") || ForeignShapes.limits(in.get("limits")));
    }
}
