package pl.aiwcorpo.mcp.portal.bff.admin;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RestController;

import pl.aiwcorpo.mcp.portal.bff.admin.AdminOperations.Op;
import pl.aiwcorpo.mcp.portal.bff.admin.AdminOperations.Upstream;
import pl.aiwcorpo.mcp.portal.bff.upstream.AdminPreconditions;
import pl.aiwcorpo.mcp.portal.bff.upstream.SettingsViews;
import pl.aiwcorpo.mcp.portal.bff.web.ApiException;
import tools.jackson.databind.JsonNode;

/**
 * The security settings of the installation and the marks of tools that always need a code (C12 over C5). The portal does
 * not decide what loosens: a document that loosens anything, and the removal of a mark, need a fresh MFA, which the gateway
 * judges against the window an administrator set, and its {@code 401 step_up_required} becomes the portal's own with the login to
 * take. Both writes change the access of everyone, so they must come from the portal page itself.
 */
@RestController
class SecuritySettingsController {

    private static final String SETTINGS = "/admin/v1/settings/security";
    private static final String MARK = "/admin/v1/registry/servers/{serverId}/tools/{tool}/always-confirm";
    private static final String SETTINGS_REJECTIONS = "admin_mfa_max_age_out_of_range,confirmation_floor_below_minimum,"
            + "confirmation_default_below_floor,confirmation_user_choice_not_allowed,auto_accept_not_allowed";

    private final AdminOperations operations;

    SecuritySettingsController(AdminOperations operations) {
        this.operations = operations;
    }

    @GetMapping("/api/v1/admin/settings/security")
    ResponseEntity<Object> get(Authentication authentication, HttpServletRequest request, HttpServletResponse response) {
        return operations.read(authentication, request, response,
                () -> Op.read(Upstream.GATEWAY, SETTINGS, SettingsViews::securitySettings));
    }

    @PutMapping("/api/v1/admin/settings/security")
    ResponseEntity<Object> put(Authentication authentication, HttpServletRequest request, HttpServletResponse response) {
        return operations.write(null, authentication, request, response, () -> {
            AdminPreconditions preconditions = AdminOperations.ifMatchRequired(request);
            JsonNode body = AdminInput.securitySettings(AdminBody.read(request));
            if (body == null) {
                throw ApiException.badRequest();
            }
            return new Op(Upstream.GATEWAY, HttpMethod.PUT, SETTINGS, new Object[0], body, preconditions, false, true,
                    SettingsViews::securitySettings, SETTINGS_REJECTIONS, null);
        });
    }

    @GetMapping("/api/v1/admin/always-confirm")
    ResponseEntity<Object> marks(Authentication authentication, HttpServletRequest request, HttpServletResponse response) {
        return operations.read(authentication, request, response,
                () -> Op.read(Upstream.GATEWAY, "/admin/v1/always-confirm", SettingsViews::alwaysConfirmList));
    }

    @PutMapping("/api/v1/admin/registry/servers/{serverId}/tools/{tool}/always-confirm")
    ResponseEntity<Object> mark(@PathVariable String serverId, @PathVariable String tool, Authentication authentication,
                                HttpServletRequest request, HttpServletResponse response) {
        return operations.write(null, authentication, request, response, () -> {
            AdminTargets.requireTarget(serverId, tool);
            return new Op(Upstream.GATEWAY, HttpMethod.PUT, MARK, new Object[] {serverId, tool}, null,
                    AdminPreconditions.NONE, false, false, null, "always_confirm_not_applicable,tool_not_approved", null);
        });
    }

    @DeleteMapping("/api/v1/admin/registry/servers/{serverId}/tools/{tool}/always-confirm")
    ResponseEntity<Object> unmark(@PathVariable String serverId, @PathVariable String tool, Authentication authentication,
                                  HttpServletRequest request, HttpServletResponse response) {
        return operations.write(null, authentication, request, response, () -> {
            AdminTargets.requireTarget(serverId, tool);
            return new Op(Upstream.GATEWAY, HttpMethod.DELETE, MARK, new Object[] {serverId, tool}, null,
                    AdminPreconditions.NONE, false, true, null, null, null);
        });
    }
}
