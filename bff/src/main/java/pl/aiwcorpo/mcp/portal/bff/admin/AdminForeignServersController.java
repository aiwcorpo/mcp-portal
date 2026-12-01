package pl.aiwcorpo.mcp.portal.bff.admin;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

import pl.aiwcorpo.mcp.portal.bff.admin.AdminOperations.Op;
import pl.aiwcorpo.mcp.portal.bff.admin.AdminOperations.Upstream;
import pl.aiwcorpo.mcp.portal.bff.upstream.AdminPreconditions;
import pl.aiwcorpo.mcp.portal.bff.upstream.AdminViews;
import pl.aiwcorpo.mcp.portal.bff.upstream.ContractValues;
import pl.aiwcorpo.mcp.portal.bff.web.ApiException;
import tools.jackson.databind.JsonNode;

/**
 * Foreign servers, the ones the connector serves (C12 over C5): the only place where one is registered. Adding and
 * changing need a fresh MFA, as for any server; a change that only switches the server off does not. The list, the
 * connection approval, the refresh and the removal are the operations of {@code /api/v1/admin/servers}: the list shows
 * a foreign server with its {@code kind} and the leg to the connector, and this view adds what the connector reported.
 */
@RestController
class AdminForeignServersController {

    private final AdminOperations operations;

    AdminForeignServersController(AdminOperations operations) {
        this.operations = operations;
    }

    @PostMapping("/api/v1/admin/foreign-servers")
    ResponseEntity<Object> create(Authentication authentication, HttpServletRequest request, HttpServletResponse response) {
        return operations.write(null, authentication, request, response, () -> {
            JsonNode body = ForeignInput.add(AdminBody.read(request));
            if (body == null) {
                throw ApiException.badRequest();
            }
            return new Op(Upstream.GATEWAY, HttpMethod.POST, "/admin/v1/foreign-servers", new Object[0], body,
                    AdminPreconditions.NONE, true, false, AdminViews::server, "server_rejected", "server_exists");
        });
    }

    @GetMapping("/api/v1/admin/foreign-servers/{serverId}")
    ResponseEntity<Object> get(@PathVariable String serverId, Authentication authentication, HttpServletRequest request,
                               HttpServletResponse response) {
        return operations.read(authentication, request, response, () -> {
            requireServerId(serverId);
            return Op.read(Upstream.GATEWAY, "/admin/v1/foreign-servers/{serverId}", AdminViews::foreignServer, serverId);
        });
    }

    /**
     * Turning {@code noneAgentsAllowed} on needs a fresh MFA whatever else the body holds; such a body names {@code auth},
     * so it is never the one body that only disables, and the check of {@link AdminInput#onlyDisables} covers it.
     */
    @PatchMapping("/api/v1/admin/foreign-servers/{serverId}")
    ResponseEntity<Object> update(@PathVariable String serverId, Authentication authentication, HttpServletRequest request,
                                  HttpServletResponse response) {
        return operations.write(validOrNull(serverId), authentication, request, response, () -> {
            requireServerId(serverId);
            JsonNode body = ForeignInput.patch(AdminBody.read(request));
            if (body == null) {
                throw ApiException.badRequest();
            }
            return new Op(Upstream.GATEWAY, HttpMethod.PATCH, "/admin/v1/foreign-servers/{serverId}", new Object[] {serverId},
                    body, AdminOperations.ifMatchRequired(request), !AdminInput.onlyDisables(body), false,
                    AdminViews::foreignServer, "server_rejected", null);
        });
    }

    private static void requireServerId(String serverId) {
        if (!ContractValues.isServerId(serverId)) {
            throw ApiException.badRequest();
        }
    }

    private static String validOrNull(String serverId) {
        return ContractValues.isServerId(serverId) ? serverId : null;
    }
}
