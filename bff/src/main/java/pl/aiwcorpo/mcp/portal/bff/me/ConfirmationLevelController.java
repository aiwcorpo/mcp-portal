package pl.aiwcorpo.mcp.portal.bff.me;

import java.io.IOException;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RestController;

import pl.aiwcorpo.mcp.portal.bff.config.PublicUrls;
import pl.aiwcorpo.mcp.portal.bff.security.PortalUser;
import pl.aiwcorpo.mcp.portal.bff.security.StepUpPolicy;
import pl.aiwcorpo.mcp.portal.bff.token.BearerToken;
import pl.aiwcorpo.mcp.portal.bff.token.UserTokens;
import pl.aiwcorpo.mcp.portal.bff.upstream.AdminPreconditions;
import pl.aiwcorpo.mcp.portal.bff.upstream.AdminReply;
import pl.aiwcorpo.mcp.portal.bff.upstream.GatewayAdminClient;
import pl.aiwcorpo.mcp.portal.bff.upstream.SettingsViews;
import pl.aiwcorpo.mcp.portal.bff.upstream.UpstreamException;
import pl.aiwcorpo.mcp.portal.bff.web.ApiError;
import pl.aiwcorpo.mcp.portal.bff.web.ApiException;
import pl.aiwcorpo.mcp.portal.bff.web.RequestIds;
import pl.aiwcorpo.mcp.portal.bff.web.ReturnPaths;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The confirmation level of the signed-in user (C12 over C5 {@code /admin/v1/me/confirmation-level}), open to every user:
 * the gateway keeps the choice per user and refuses what the installation does not allow. Raising needs nothing;
 * lowering needs a fresh MFA, which the gateway judges and whose {@code 401 step_up_required} the portal turns into its
 * own with the login to take. The gateway writes the audit event.
 */
@RestController
class ConfirmationLevelController {

    private static final String PATH = "/admin/v1/me/confirmation-level";
    private static final String RETURN_PATH = "/settings";
    private static final int MAX_BODY = 1024;
    private static final JsonMapper MAPPER = JsonMapper.builder().build();

    private final UserTokens tokens;
    private final GatewayAdminClient gateway;
    private final StepUpPolicy stepUp;
    private final PublicUrls publicUrls;

    ConfirmationLevelController(UserTokens tokens, GatewayAdminClient gateway, StepUpPolicy stepUp, PublicUrls publicUrls) {
        this.tokens = tokens;
        this.gateway = gateway;
        this.stepUp = stepUp;
        this.publicUrls = publicUrls;
    }

    @GetMapping("/api/v1/me/confirmation-level")
    ResponseEntity<Object> get(Authentication authentication, HttpServletRequest request, HttpServletResponse response) {
        PortalUser.from(authentication);
        return call(HttpMethod.GET, null, authentication, request, response);
    }

    @PutMapping("/api/v1/me/confirmation-level")
    ResponseEntity<Object> put(Authentication authentication, HttpServletRequest request, HttpServletResponse response) {
        PortalUser.from(authentication);
        // Lowering the own level widens access, so it must come from the portal page itself, like an approval.
        if (!"same-origin".equals(request.getHeader("Sec-Fetch-Site"))) {
            throw new ApiException(HttpStatus.FORBIDDEN, ApiError.of(ApiError.CSRF_INVALID));
        }
        JsonNode body = level(request);
        if (body == null) {
            throw ApiException.badRequest();
        }
        return call(HttpMethod.PUT, body, authentication, request, response);
    }

    private ResponseEntity<Object> call(HttpMethod method, JsonNode body, Authentication authentication,
                                        HttpServletRequest request, HttpServletResponse response) {
        try {
            BearerToken token = tokens.tokenFor(UserTokens.Audience.GATEWAY_ADMIN, authentication, request, response);
            AdminReply reply = gateway.admin(method, PATH, new Object[0], token, RequestIds.of(request),
                    AdminPreconditions.NONE, body);
            JsonNode shown = reply.body() == null ? null : SettingsViews.confirmationLevel(reply.body());
            if (shown == null) {
                throw new UpstreamException("gateway admin", 502, null);
            }
            return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(shown);
        } catch (UpstreamException e) {
            throw refusal(e, request);
        }
    }

    private RuntimeException refusal(UpstreamException e, HttpServletRequest request) {
        return switch (e.status()) {
            case 400 -> ApiException.badRequest();
            case 401 -> "step_up_required".equals(e.error())
                    ? stepUp.required(ReturnPaths.pageOf(request, publicUrls, RETURN_PATH)) : e;
            case 409 -> keeps(e, "confirmation_level_fixed", HttpStatus.CONFLICT);
            case 422 -> keeps(e, "confirmation_level_below_floor", HttpStatus.UNPROCESSABLE_ENTITY);
            default -> e;
        };
    }

    private static RuntimeException keeps(UpstreamException e, String error, HttpStatus status) {
        return error.equals(e.error()) ? new ApiException(status, ApiError.of(error)) : e;
    }

    /** {@code ConfirmationLevelRequest}: {@code level} is a level, or null to clear the choice. */
    private static JsonNode level(HttpServletRequest request) {
        try {
            byte[] raw = request.getInputStream().readNBytes(MAX_BODY + 1);
            if (raw.length == 0 || raw.length > MAX_BODY || !(MAPPER.readTree(raw) instanceof ObjectNode in)
                    || in.size() != 1 || !in.has("level")) {
                return null;
            }
            JsonNode level = in.get("level");
            return level.isNull() || SettingsViews.LEVELS.contains(level.asString("")) && level.isString() ? in : null;
        } catch (IOException | JacksonException e) {
            return null;
        }
    }
}
