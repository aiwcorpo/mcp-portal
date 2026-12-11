package pl.aiwcorpo.mcp.portal.bff.admin;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RestController;

import pl.aiwcorpo.mcp.portal.bff.admin.AdminOperations.Op;
import pl.aiwcorpo.mcp.portal.bff.admin.AdminOperations.Upstream;
import pl.aiwcorpo.mcp.portal.bff.upstream.AdminPreconditions;
import pl.aiwcorpo.mcp.portal.bff.upstream.AgentViews;
import pl.aiwcorpo.mcp.portal.bff.upstream.ContractValues;
import pl.aiwcorpo.mcp.portal.bff.web.ApiException;
import tools.jackson.databind.JsonNode;

/**
 * The registry of autonomous agents (C12 over C5 {@code /admin/v1/agent-clients}). Registering, changing, removing,
 * recording a key rotation and resuming need a fresh MFA, which the portal asks for before the call and the gateway
 * checks again; suspending needs none, so an incident does not wait for a second factor. The owner of an agent sees it
 * and suspends it without the administrator group (the gateway narrows the list with {@code owner=me} and answers
 * {@code 404} for another person's agent); only an administrator resumes it. Every write except suspending
 * must come from the portal page itself. The text of a suspension reason goes to the gateway only: it is in no log and
 * no audit event of the portal, and it is shown back only as {@code suspendReason} of the agent ({@code AgentClient} of C12).
 */
@RestController
class AgentClientsController {

    private static final String LIST = "/admin/v1/agent-clients";
    private static final String ONE = "/admin/v1/agent-clients/{clientId}";
    private static final String SWITCH = "/admin/v1/agent-clients/{clientId}/kill-switch";
    private static final String REJECTIONS = "agent_rejected";

    private final AdminOperations operations;

    AgentClientsController(AdminOperations operations) {
        this.operations = operations;
    }

    @GetMapping("/api/v1/agent-clients")
    ResponseEntity<Object> listMine(Authentication authentication, HttpServletRequest request, HttpServletResponse response) {
        return operations.readAsUser(authentication, request, response,
                () -> Op.read(Upstream.GATEWAY, LIST + "?owner=me", AgentViews::agents));
    }

    @PutMapping("/api/v1/agent-clients/{clientId}/kill-switch")
    ResponseEntity<Object> suspendMine(@PathVariable String clientId, Authentication authentication,
                                       HttpServletRequest request, HttpServletResponse response) {
        return operations.writeAsUser(authentication, request, response, () -> {
            Op op = suspendOp(clientId, request);
            return new Op(op.upstream(), op.method(), op.uri(), op.variables(), op.body(), op.preconditions(), false, false,
                    null, null, null, null, true, true);
        });
    }

    @GetMapping("/api/v1/admin/agent-clients")
    ResponseEntity<Object> list(Authentication authentication, HttpServletRequest request, HttpServletResponse response) {
        return operations.read(authentication, request, response,
                () -> Op.read(Upstream.GATEWAY, LIST, AgentViews::agents));
    }

    @PostMapping("/api/v1/admin/agent-clients")
    ResponseEntity<Object> create(Authentication authentication, HttpServletRequest request, HttpServletResponse response) {
        return operations.write(null, authentication, request, response, () -> {
            JsonNode body = AdminInput.agentCreate(AdminBody.read(request));
            if (body == null) {
                throw ApiException.badRequest();
            }
            return new Op(Upstream.GATEWAY, HttpMethod.POST, LIST, new Object[0], body, AdminPreconditions.NONE, true, true,
                    AgentViews::agent, REJECTIONS, "agent_exists");
        });
    }

    @GetMapping("/api/v1/admin/agent-clients/{clientId}")
    ResponseEntity<Object> get(@PathVariable String clientId, Authentication authentication, HttpServletRequest request,
                               HttpServletResponse response) {
        return operations.read(authentication, request, response, () -> {
            requireClientId(clientId);
            return Op.read(Upstream.GATEWAY, ONE, AgentViews::agent, clientId);
        });
    }

    @PatchMapping("/api/v1/admin/agent-clients/{clientId}")
    ResponseEntity<Object> update(@PathVariable String clientId, Authentication authentication, HttpServletRequest request,
                                  HttpServletResponse response) {
        return operations.write(null, authentication, request, response, () -> {
            requireClientId(clientId);
            AdminPreconditions preconditions = AdminOperations.ifMatchRequired(request);
            JsonNode body = AdminInput.agentPatch(AdminBody.read(request));
            if (body == null) {
                throw ApiException.badRequest();
            }
            return new Op(Upstream.GATEWAY, HttpMethod.PATCH, ONE, new Object[] {clientId}, body, preconditions, true, true,
                    AgentViews::agent, REJECTIONS, null);
        });
    }

    /** Idempotent at the gateway ({@code 204} also for an agent that is not there). Like the other fresh-MFA writes it must come from the portal page itself. */
    @DeleteMapping("/api/v1/admin/agent-clients/{clientId}")
    ResponseEntity<Object> delete(@PathVariable String clientId, Authentication authentication, HttpServletRequest request,
                                  HttpServletResponse response) {
        return operations.write(null, authentication, request, response, () -> {
            requireClientId(clientId);
            return new Op(Upstream.GATEWAY, HttpMethod.DELETE, ONE, new Object[] {clientId}, null, AdminPreconditions.NONE,
                    true, true, null, null, null);
        });
    }

    /** Only a record kept by the administrator (the gateway does not see the key); a fresh-MFA write, so the portal page itself. */
    @PostMapping("/api/v1/admin/agent-clients/{clientId}/key-rotated")
    ResponseEntity<Object> keyRotated(@PathVariable String clientId, Authentication authentication,
                                      HttpServletRequest request, HttpServletResponse response) {
        return operations.write(null, authentication, request, response, () -> {
            requireClientId(clientId);
            return new Op(Upstream.GATEWAY, HttpMethod.POST, "/admin/v1/agent-clients/{clientId}/key-rotated",
                    new Object[] {clientId}, null, AdminPreconditions.NONE, true, true, null, null, null);
        });
    }

    @PutMapping("/api/v1/admin/agent-clients/{clientId}/kill-switch")
    ResponseEntity<Object> suspend(@PathVariable String clientId, Authentication authentication,
                                   HttpServletRequest request, HttpServletResponse response) {
        return operations.write(null, authentication, request, response, () -> suspendOp(clientId, request));
    }

    /** Lifting the suspension gives the agent back its access, so it needs the fresh MFA and the portal page itself. */
    @DeleteMapping("/api/v1/admin/agent-clients/{clientId}/kill-switch")
    ResponseEntity<Object> resume(@PathVariable String clientId, Authentication authentication,
                                  HttpServletRequest request, HttpServletResponse response) {
        return operations.write(null, authentication, request, response, () -> {
            requireClientId(clientId);
            return new Op(Upstream.GATEWAY, HttpMethod.DELETE, SWITCH, new Object[] {clientId}, null,
                    AdminPreconditions.NONE, true, true, null, null, null);
        });
    }

    private static Op suspendOp(String clientId, HttpServletRequest request) {
        requireClientId(clientId);
        JsonNode body = AdminInput.killSwitch(AdminBody.read(request));
        if (body == null) {
            throw ApiException.badRequest();
        }
        return new Op(Upstream.GATEWAY, HttpMethod.PUT, SWITCH, new Object[] {clientId}, body, AdminPreconditions.NONE,
                false, false, null, null, null);
    }

    /** An id that does not fit the pattern is a malformed request, never a missing resource. */
    private static void requireClientId(String clientId) {
        if (!ContractValues.isAgentClientId(clientId)) {
            throw ApiException.badRequest();
        }
    }
}
