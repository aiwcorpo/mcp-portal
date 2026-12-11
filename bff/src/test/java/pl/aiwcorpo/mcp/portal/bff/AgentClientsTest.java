package pl.aiwcorpo.mcp.portal.bff;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.anyRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.request;
import static com.github.tomakehurst.wiremock.client.WireMock.urlPathEqualTo;
import static org.assertj.core.api.Assertions.assertThat;

import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;

import com.github.tomakehurst.wiremock.client.ResponseDefinitionBuilder;
import com.github.tomakehurst.wiremock.verification.LoggedRequest;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import pl.aiwcorpo.mcp.portal.bff.support.ContractSchemas;
import pl.aiwcorpo.mcp.portal.bff.support.FakeIdp;
import pl.aiwcorpo.mcp.portal.bff.support.TestBrowser;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * The registry of autonomous agents (C12 over C5): who may call what, where the fresh MFA is asked for, what is passed on
 * from the gateway and what a body or an answer outside the closed schemas does.
 */
class AgentClientsTest extends PortalHarness {

    private static final String ETAG = "\"Zx8Tq2LmWk93vNpA\"";
    private static final String OTHER_ETAG = "\"Qm4Rt7NpVk21xYzB\"";
    private static final Map<String, String> SAME_ORIGIN = Map.of("Sec-Fetch-Site", "same-origin");
    private static final Map<String, String> SAME_ORIGIN_MATCH = Map.of("Sec-Fetch-Site", "same-origin", "If-Match", ETAG);

    private static final String MINE = "/api/v1/agent-clients";
    private static final String MINE_SWITCH = "/api/v1/agent-clients/{clientId}/kill-switch";
    private static final String LIST = "/api/v1/admin/agent-clients";
    private static final String ONE = "/api/v1/admin/agent-clients/{clientId}";
    private static final String KEY = "/api/v1/admin/agent-clients/{clientId}/key-rotated";
    private static final String SWITCH = "/api/v1/admin/agent-clients/{clientId}/kill-switch";
    private static final String AGENT = "agent-reports";
    private static final String GATEWAY_LIST = "/admin/v1/agent-clients";
    private static final String GATEWAY_ONE = "/admin/v1/agent-clients/agent-reports";
    private static final String GATEWAY_KEY = "/admin/v1/agent-clients/agent-reports/key-rotated";
    private static final String GATEWAY_SWITCH = "/admin/v1/agent-clients/agent-reports/kill-switch";

    @AfterEach
    void defaultStubs() {
        GATEWAY.resetToDefaultMappings();
        GATEWAY.resetRequests();
    }

    private TestBrowser signedIn(FakeIdp.User user, Instant authTime) {
        TestBrowser browser = login(user, authTime);
        browser.get("/api/v1/me");
        return browser;
    }

    private TestBrowser admin() {
        return signedIn(CAROL, Instant.now());
    }

    private TestBrowser adminWithStaleLogin() {
        return signedIn(CAROL, Instant.now().minus(Duration.ofHours(2)));
    }

    private TestBrowser owner() {
        return signedIn(ALICE, Instant.now());
    }

    private static void stub(String method, String path, int status, String body, String... headers) {
        ResponseDefinitionBuilder answer = aResponse().withStatus(status).withHeader("Content-Type", "application/json")
                .withBody(body);
        for (int i = 0; i < headers.length; i += 2) {
            answer.withHeader(headers[i], headers[i + 1]);
        }
        GATEWAY.stubFor(request(method, urlPathEqualTo(path)).atPriority(1).willReturn(answer));
    }

    private static List<LoggedRequest> sent(String path) {
        return GATEWAY.findAll(anyRequestedFor(urlPathEqualTo(path)));
    }

    private static String etagOf(HttpResponse<String> response) {
        return response.headers().firstValue("ETag").orElse("").replace("--gzip", "");
    }

    private static String path(String template) {
        return template.replace("{clientId}", AGENT);
    }

    private static JsonNode agent() {
        return C12.responseExample("GET", ONE, 200, "agent");
    }

    private static JsonNode agents() {
        return C12.responseExample("GET", LIST, 200, "agent");
    }

    private static String createBody() {
        return C12.requestExample("POST", LIST, "reports").toString();
    }

    private static String patchBody() {
        return C12.requestExample("PATCH", ONE, "raise_to_update").toString();
    }

    private static String switchBody() {
        return C12.requestExample("PUT", SWITCH, "incident").toString();
    }

    private static String errorOf(HttpResponse<String> response) {
        return JSON.readTree(response.body()).get("error").asString();
    }

    @Test
    void theContractExamplesOfTheAgentsPassThroughWithTheEtagOfTheOne() {
        TestBrowser admin = admin();
        stub("GET", GATEWAY_LIST, 200, agents().toString());
        stub("GET", GATEWAY_ONE, 200, agent().toString(), "ETag", ETAG);

        HttpResponse<String> list = admin.get(LIST);
        HttpResponse<String> one = admin.get(path(ONE));

        C12.assertResponse("GET", LIST, list);
        C12.assertResponse("GET", ONE, one);
        assertThat(JSON.readTree(list.body())).isEqualTo(agents());
        assertThat(JSON.readTree(one.body())).isEqualTo(agent());
        assertThat(etagOf(one)).isEqualTo(ETAG);
        assertThat(sent(GATEWAY_LIST).getFirst().getQueryParams()).doesNotContainKey("owner");
        assertThat(sent(GATEWAY_ONE).getFirst().getHeader("Authorization")).startsWith("Bearer xt-mcp-gateway-admin-");
    }

    @Test
    void anOwnerWithoutTheAdminGroupSeesTheAgentsTheGatewayNarrowsToThem() {
        stub("GET", GATEWAY_LIST, 200, agents().toString());

        HttpResponse<String> response = owner().get(MINE);

        C12.assertResponse("GET", MINE, response);
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(response.body())).isEqualTo(agents());
        assertThat(sent(GATEWAY_LIST).getFirst().getQueryParams().get("owner").firstValue()).isEqualTo("me");
    }

    @Test
    void anOwnerSuspendsAnAgentWithoutAFreshMfaAndWithoutTheGroup() {
        TestBrowser stale = signedIn(ALICE, Instant.now().minus(Duration.ofHours(2)));
        stub("PUT", GATEWAY_SWITCH, 204, "");

        HttpResponse<String> response = stale.request("PUT", path(MINE_SWITCH), switchBody(), true, Map.of());

        C12.assertResponse("PUT", MINE_SWITCH, response);
        assertThat(response.statusCode()).isEqualTo(204);
        LoggedRequest forwarded = sent(GATEWAY_SWITCH).getFirst();
        assertThat(JSON.readTree(forwarded.getBodyAsString())).isEqualTo(JSON.readTree(switchBody()));
    }

    @Test
    void anotherPersonsAgentIsNotFoundForTheOwnerView() {
        stub("PUT", GATEWAY_SWITCH, 404, "{\"error\":\"not_found_or_denied\"}");

        HttpResponse<String> response = owner().request("PUT", path(MINE_SWITCH), switchBody(), true, Map.of());

        C12.assertResponse("PUT", MINE_SWITCH, response);
        assertThat(response.statusCode()).isEqualTo(404);
        assertThat(errorOf(response)).isEqualTo("not_found_or_denied");
    }

    @Test
    void aUserWithoutTheAdminGroupGetsForbiddenOnEveryAdminOperationAndNothingIsSentUpstream() {
        TestBrowser alice = owner();
        String one = path(ONE);

        List<HttpResponse<String>> responses = List.of(
                alice.get(LIST),
                alice.request("POST", LIST, createBody(), true, SAME_ORIGIN),
                alice.get(one),
                alice.request("PATCH", one, patchBody(), true, SAME_ORIGIN_MATCH),
                alice.request("DELETE", one, null, true, SAME_ORIGIN),
                alice.request("POST", path(KEY), null, true, SAME_ORIGIN),
                alice.request("PUT", path(SWITCH), switchBody(), true, SAME_ORIGIN),
                alice.request("DELETE", path(SWITCH), null, true, SAME_ORIGIN));

        for (HttpResponse<String> response : responses) {
            assertThat(response.statusCode()).isEqualTo(403);
            assertThat(errorOf(response)).isEqualTo("access_denied");
        }
        assertThat(sent(GATEWAY_LIST)).isEmpty();
        assertThat(sent(GATEWAY_ONE)).isEmpty();
        assertThat(sent(GATEWAY_KEY)).isEmpty();
        assertThat(sent(GATEWAY_SWITCH)).isEmpty();
    }

    @Test
    void withoutASessionEveryOperationIsUnauthenticated() {
        TestBrowser anonymous = browser();
        assertThat(anonymous.get(MINE).statusCode()).isEqualTo(401);
        assertThat(anonymous.get(LIST).statusCode()).isEqualTo(401);
        assertThat(anonymous.get(path(ONE)).statusCode()).isEqualTo(401);
    }

    @Test
    void registeringAnAgentNeedsAFreshMfaAndThePortalPageAndPassesItsBodyAndTheEtag() {
        stub("POST", GATEWAY_LIST, 201, agent().toString(), "ETag", OTHER_ETAG);

        HttpResponse<String> stale = adminWithStaleLogin().request("POST", LIST, createBody(), true, SAME_ORIGIN);
        HttpResponse<String> foreign = admin().request("POST", LIST, createBody(), true, Map.of());
        assertThat(stale.statusCode()).isEqualTo(401);
        assertThat(errorOf(stale)).isEqualTo("step_up_required");
        assertThat(foreign.statusCode()).isEqualTo(403);
        assertThat(errorOf(foreign)).isEqualTo("csrf_invalid");
        assertThat(sent(GATEWAY_LIST)).isEmpty();

        HttpResponse<String> response = admin().request("POST", LIST, createBody(), true, SAME_ORIGIN);

        C12.assertResponse("POST", LIST, stale);
        C12.assertResponse("POST", LIST, response);
        assertThat(response.statusCode()).isEqualTo(201);
        assertThat(JSON.readTree(response.body())).isEqualTo(agent());
        assertThat(JSON.readTree(sent(GATEWAY_LIST).getFirst().getBodyAsString())).isEqualTo(JSON.readTree(createBody()));
    }

    @Test
    void anExistingAgentIs409AndARefusedSettingIs422WithItsReasonAndSafeMessage() {
        TestBrowser admin = admin();
        stub("POST", GATEWAY_LIST, 409, "{\"error\":\"agent_exists\"}");
        HttpResponse<String> exists = admin.request("POST", LIST, createBody(), true, SAME_ORIGIN);
        assertThat(exists.statusCode()).isEqualTo(409);
        assertThat(errorOf(exists)).isEqualTo("agent_exists");
        C12.assertResponse("POST", LIST, exists);

        stub("POST", GATEWAY_LIST, 422, "{\"error\":\"agent_rejected\",\"reason\":\"agent_group_not_allowed\","
                + "\"message\":\"mcp-jira-destructive cannot be granted to an agent\"}");
        HttpResponse<String> rejected = admin.request("POST", LIST, createBody(), true, SAME_ORIGIN);
        C12.assertResponse("POST", LIST, rejected);
        assertThat(rejected.statusCode()).isEqualTo(422);
        JsonNode body = JSON.readTree(rejected.body());
        assertThat(body.get("error").asString()).isEqualTo("agent_rejected");
        assertThat(body.get("reason").asString()).isEqualTo("agent_group_not_allowed");
        assertThat(body.get("message").asString()).isEqualTo("mcp-jira-destructive cannot be granted to an agent");

        stub("POST", GATEWAY_LIST, 409, "{\"error\":\"server_exists\"}");
        assertThat(admin.request("POST", LIST, createBody(), true, SAME_ORIGIN).statusCode())
                .as("a conflict the contract does not list for this operation").isEqualTo(503);
    }

    @Test
    void changingAnAgentNeedsAFreshMfaAndIfMatchAndAnswersWithTheNewEtag() {
        stub("PATCH", GATEWAY_ONE, 200, agent().toString(), "ETag", OTHER_ETAG);
        String one = path(ONE);

        HttpResponse<String> stale = adminWithStaleLogin().request("PATCH", one, patchBody(), true, SAME_ORIGIN_MATCH);
        assertThat(stale.statusCode()).isEqualTo(401);
        C12.assertResponse("PATCH", ONE, stale);
        assertThat(sent(GATEWAY_ONE)).isEmpty();

        TestBrowser admin = admin();
        HttpResponse<String> missing = admin.request("PATCH", one, patchBody(), true, SAME_ORIGIN);
        HttpResponse<String> malformed = admin.request("PATCH", one, patchBody(), true,
                Map.of("Sec-Fetch-Site", "same-origin", "If-Match", "W/\"x\""));
        assertThat(missing.statusCode()).isEqualTo(428);
        assertThat(malformed.statusCode()).isEqualTo(400);
        C12.assertResponse("PATCH", ONE, missing);
        C12.assertResponse("PATCH", ONE, malformed);
        assertThat(sent(GATEWAY_ONE)).isEmpty();

        HttpResponse<String> response = admin.request("PATCH", one, patchBody(), true, SAME_ORIGIN_MATCH);

        C12.assertResponse("PATCH", ONE, response);
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(etagOf(response)).isEqualTo(OTHER_ETAG);
        LoggedRequest forwarded = sent(GATEWAY_ONE).getFirst();
        assertThat(forwarded.getHeader("If-Match")).isEqualTo(ETAG);
        assertThat(JSON.readTree(forwarded.getBodyAsString())).isEqualTo(JSON.readTree(patchBody()));
    }

    @Test
    void aStaleTagIs412AndARefusedChangeIs422() {
        TestBrowser admin = admin();
        stub("PATCH", GATEWAY_ONE, 412, "{\"error\":\"precondition_failed\"}");
        HttpResponse<String> stale = admin.request("PATCH", path(ONE), patchBody(), true, SAME_ORIGIN_MATCH);
        assertThat(stale.statusCode()).isEqualTo(412);
        C12.assertResponse("PATCH", ONE, stale);

        stub("PATCH", GATEWAY_ONE, 422, "{\"error\":\"agent_rejected\",\"reason\":\"max_risk_not_allowed\"}");
        HttpResponse<String> rejected = admin.request("PATCH", path(ONE), "{\"maxRisk\":\"DESTRUCTIVE\"}", true,
                SAME_ORIGIN_MATCH);
        assertThat(rejected.statusCode()).isEqualTo(422);
        assertThat(JSON.readTree(rejected.body()).get("reason").asString()).isEqualTo("max_risk_not_allowed");
        C12.assertResponse("PATCH", ONE, rejected);

        stub("PATCH", GATEWAY_ONE, 404, "{\"error\":\"not_found_or_denied\"}");
        HttpResponse<String> missing = admin.request("PATCH", path(ONE), patchBody(), true, SAME_ORIGIN_MATCH);
        assertThat(missing.statusCode()).isEqualTo(404);
        C12.assertResponse("PATCH", ONE, missing);
    }

    @Test
    void removingRecordingAKeyRotationAndResumingNeedAFreshMfa() {
        TestBrowser stale = adminWithStaleLogin();
        stub("DELETE", GATEWAY_ONE, 204, "");
        stub("POST", GATEWAY_KEY, 204, "");
        stub("DELETE", GATEWAY_SWITCH, 204, "");
        List<String[]> calls = List.of(
                new String[] {"DELETE", ONE, GATEWAY_ONE},
                new String[] {"POST", KEY, GATEWAY_KEY},
                new String[] {"DELETE", SWITCH, GATEWAY_SWITCH});

        for (String[] call : calls) {
            HttpResponse<String> refused = stale.request(call[0], path(call[1]), null, true, SAME_ORIGIN);
            assertThat(refused.statusCode()).as(call[1]).isEqualTo(401);
            assertThat(errorOf(refused)).isEqualTo("step_up_required");
            C12.assertResponse(call[0], call[1], refused);
            assertThat(sent(call[2])).as(call[1]).isEmpty();
        }

        TestBrowser admin = admin();
        for (String[] call : calls) {
            HttpResponse<String> response = admin.request(call[0], path(call[1]), null, true, SAME_ORIGIN);
            assertThat(response.statusCode()).as(call[1]).isEqualTo(204);
            C12.assertResponse(call[0], call[1], response);
            assertThat(sent(call[2])).as(call[1]).hasSize(1);
        }
    }

    @Test
    void everyFreshMfaWriteNeedsThePortalPageItself() {
        stub("DELETE", GATEWAY_SWITCH, 204, "");
        stub("DELETE", GATEWAY_ONE, 204, "");
        stub("POST", GATEWAY_KEY, 204, "");
        TestBrowser admin = admin();

        for (String[] call : List.of(new String[] {"DELETE", SWITCH}, new String[] {"DELETE", ONE},
                new String[] {"POST", KEY})) {
            HttpResponse<String> response = admin.request(call[0], path(call[1]), null, true, Map.of());
            assertThat(response.statusCode()).as(call[0] + " " + call[1]).isEqualTo(403);
            assertThat(errorOf(response)).isEqualTo("csrf_invalid");
        }
        assertThat(sent(GATEWAY_SWITCH)).isEmpty();
        assertThat(sent(GATEWAY_ONE)).isEmpty();
        assertThat(sent(GATEWAY_KEY)).isEmpty();
    }

    @Test
    void anAdministratorSuspendsAnyAgentWithoutAFreshMfa() {
        stub("PUT", GATEWAY_SWITCH, 204, "");

        HttpResponse<String> response = adminWithStaleLogin().request("PUT", path(SWITCH), switchBody(), true, Map.of());

        C12.assertResponse("PUT", SWITCH, response);
        assertThat(response.statusCode()).isEqualTo(204);
        assertThat(JSON.readTree(sent(GATEWAY_SWITCH).getFirst().getBodyAsString())).isEqualTo(JSON.readTree(switchBody()));
    }

    @Test
    void everyWriteWithoutTheCsrfTokenIs403AndNothingIsSentUpstream() {
        TestBrowser admin = admin();
        TestBrowser alice = owner();
        String one = path(ONE);

        List<HttpResponse<String>> responses = List.of(
                admin.request("POST", LIST, createBody(), false, SAME_ORIGIN),
                admin.request("PATCH", one, patchBody(), false, SAME_ORIGIN_MATCH),
                admin.request("DELETE", one, null, false, SAME_ORIGIN),
                admin.request("POST", path(KEY), null, false, SAME_ORIGIN),
                admin.request("PUT", path(SWITCH), switchBody(), false, SAME_ORIGIN),
                admin.request("DELETE", path(SWITCH), null, false, SAME_ORIGIN),
                alice.request("PUT", path(MINE_SWITCH), switchBody(), false, SAME_ORIGIN));

        for (HttpResponse<String> response : responses) {
            assertThat(response.statusCode()).isEqualTo(403);
        }
        assertThat(GATEWAY.getAllServeEvents()).isEmpty();
    }

    @Test
    void aChangeWithoutThePortalPageIsRefusedBeforeAnyCall() {
        stub("PATCH", GATEWAY_ONE, 200, agent().toString(), "ETag", OTHER_ETAG);

        HttpResponse<String> response = admin().request("PATCH", path(ONE), patchBody(), true, Map.of("If-Match", ETAG));

        assertThat(response.statusCode()).isEqualTo(403);
        assertThat(errorOf(response)).isEqualTo("csrf_invalid");
        assertThat(sent(GATEWAY_ONE)).isEmpty();
    }

    @Test
    void anOversizedBodyOnTheOwnerRouteIsRefusedAndAnOversizedBodyOfANonAdminOnTheAdminRouteIs403() {
        stub("PUT", GATEWAY_SWITCH, 204, "");
        String huge = "{\"reason\":\"" + "x".repeat(70 * 1024) + "\"}";
        TestBrowser alice = owner();

        assertThat(alice.request("PUT", path(MINE_SWITCH), huge, true, Map.of()).statusCode()).isEqualTo(400);
        HttpResponse<String> foreign = alice.request("PUT", path(SWITCH), huge, true, Map.of());
        assertThat(foreign.statusCode()).isEqualTo(403);
        assertThat(errorOf(foreign)).isEqualTo("access_denied");
        assertThat(alice.request("POST", LIST, "{\"pad\":\"" + "x".repeat(70 * 1024) + "\"}", true, SAME_ORIGIN)
                .statusCode()).isEqualTo(403);
        assertThat(sent(GATEWAY_SWITCH)).isEmpty();
        assertThat(sent(GATEWAY_LIST)).isEmpty();
    }

    @Test
    void theOwnerRouteMapsAGateway403To404AndNeverPointsToAStepUp() {
        TestBrowser alice = owner();

        stub("PUT", GATEWAY_SWITCH, 403, "{\"error\":\"access_denied\",\"message\":\"secret detail\"}");
        HttpResponse<String> denied = alice.request("PUT", path(MINE_SWITCH), switchBody(), true, Map.of());
        C12.assertResponse("PUT", MINE_SWITCH, denied);
        assertThat(denied.statusCode()).isEqualTo(404);
        assertThat(errorOf(denied)).isEqualTo("not_found_or_denied");
        assertThat(denied.body()).doesNotContain("secret detail");

        stub("PUT", GATEWAY_SWITCH, 401, "{\"error\":\"step_up_required\"}");
        HttpResponse<String> stepUp = alice.request("PUT", path(MINE_SWITCH), switchBody(), true, Map.of());
        assertThat(stepUp.statusCode()).isEqualTo(503);
        assertThat(stepUp.body()).doesNotContain("stepUpUrl");
    }

    @Test
    void aRefusedAgentCarriesOnlyTheFieldsOfTheClosedAgentRejected() {
        stub("POST", GATEWAY_LIST, 422, "{\"error\":\"agent_rejected\",\"reason\":\"max_risk_not_allowed\","
                + "\"manifestReason\":\"x\",\"min\":1,\"max\":2,\"minimum\":\"none\"}");

        HttpResponse<String> response = admin().request("POST", LIST, createBody(), true, SAME_ORIGIN);

        assertThat(response.statusCode()).isEqualTo(422);
        C12.assertResponse("POST", LIST, response);
        assertThat(JSON.readTree(response.body()).propertyNames()).doesNotContain("manifestReason", "min", "max", "minimum");
    }

    @Test
    void theUpstreamFindingTheTokenNotFreshSendsTheBrowserToTheStepUp() {
        TestBrowser admin = admin();
        stub("DELETE", GATEWAY_ONE, 401, "{\"error\":\"step_up_required\"}");

        HttpResponse<String> response = admin.request("DELETE", path(ONE), null, true, SAME_ORIGIN);

        assertThat(response.statusCode()).isEqualTo(401);
        assertThat(errorOf(response)).isEqualTo("step_up_required");
        assertThat(JSON.readTree(response.body()).get("stepUpUrl").asString()).startsWith("/api/v1/auth/login?stepUp=true");
        C12.assertResponse("DELETE", ONE, response);
    }

    @Test
    void aRefusedSuspensionKeepsItsReasonOutOfTheAuditEventAndTheLogs() {
        String reason = "Unexpected volume of calls from the ledger job";
        stub("PUT", GATEWAY_SWITCH, 404, "{\"error\":\"not_found_or_denied\"}");
        int events = auditEvents().size();
        int logged = LOGS.list.size();

        HttpResponse<String> response = admin().request("PUT", path(SWITCH), "{\"reason\":\"" + reason + "\"}", true,
                Map.of());

        assertThat(response.statusCode()).isEqualTo(404);
        assertThat(auditEvents().subList(events, auditEvents().size())).isNotEmpty()
                .allSatisfy(event -> {
                    ContractSchemas.assertValid(AUDIT, event);
                    assertThat(event.toString()).doesNotContain(reason);
                });
        assertThat(LOGS.list.subList(logged, LOGS.list.size()))
                .allSatisfy(event -> assertThat(event.getFormattedMessage()).doesNotContain(reason));
    }

    @Test
    void aReasonThatIsMissingTooLongHiddenOrAnExtraFieldIsRefusedBeforeAnyCall() {
        TestBrowser admin = admin();
        String tooLong = "{\"reason\":\"" + "x".repeat(201) + "\"}";
        List<String> bodies = List.of("", "[]", "{}", "{\"reason\":\"\"}", tooLong, "{\"reason\":\"a\\u200Bb\"}",
                "{\"reason\":\"a\\nb\"}", "{\"reason\":\"ok\",\"extra\":1}", "{\"reason\":5}");

        for (String body : bodies) {
            assertThat(admin.request("PUT", path(SWITCH), body, true, Map.of()).statusCode()).as(body).isEqualTo(400);
            assertThat(owner().request("PUT", path(MINE_SWITCH), body, true, Map.of()).statusCode()).as(body).isEqualTo(400);
        }
        assertThat(sent(GATEWAY_SWITCH)).isEmpty();
    }

    @Test
    void bodiesOutsideTheClosedSchemasNeverReachTheGateway() {
        TestBrowser admin = admin();
        JsonNode create = JSON.readTree(createBody());

        ObjectNode noOwner = (ObjectNode) create.deepCopy();
        noOwner.remove("ownerSub");
        ObjectNode badId = (ObjectNode) create.deepCopy();
        badId.put("clientId", "reports");
        ObjectNode internalSub = (ObjectNode) create.deepCopy();
        internalSub.put("serviceAccountSub", "system:gateway");
        ObjectNode unknownRisk = (ObjectNode) create.deepCopy();
        unknownRisk.put("maxRisk", "ADMIN");
        ObjectNode extra = (ObjectNode) create.deepCopy();
        extra.put("status", "suspended");
        ObjectNode twice = (ObjectNode) create.deepCopy();
        twice.putArray("allowedGroups").add("mcp-jira-read").add("mcp-jira-read");
        ObjectNode notAGroup = (ObjectNode) create.deepCopy();
        notAGroup.putArray("allowedGroups").add("jira-read");
        ObjectNode tooMany = (ObjectNode) create.deepCopy();
        ArrayNode groups = tooMany.putArray("allowedGroups");
        for (int i = 0; i < 101; i++) {
            groups.add("mcp-g" + i);
        }

        for (JsonNode body : List.of(noOwner, badId, internalSub, unknownRisk, extra, twice, notAGroup, tooMany)) {
            assertThat(admin.request("POST", LIST, body.toString(), true, SAME_ORIGIN).statusCode()).as(body.toString())
                    .isEqualTo(400);
        }
        for (String body : List.of("{}", "[]", "", "{\"clientId\":\"agent-reports\"}", "{\"status\":\"active\"}",
                "{\"maxRisk\":\"HIGH\"}", "{\"delegationAllowed\":\"yes\"}", "{\"ownerSub\":\"\"}")) {
            assertThat(admin.request("PATCH", path(ONE), body, true, SAME_ORIGIN_MATCH).statusCode()).as(body).isEqualTo(400);
        }
        assertThat(sent(GATEWAY_LIST)).isEmpty();
        assertThat(sent(GATEWAY_ONE)).isEmpty();
    }

    @Test
    void aClientIdOutsideThePatternIsABadRequestNeverANotFound() {
        TestBrowser admin = admin();
        for (String id : List.of("reports", "agent-", "agent-Reports", "agent--x", "agent-" + "a".repeat(60))) {
            assertThat(admin.get("/api/v1/admin/agent-clients/" + id).statusCode()).as(id).isEqualTo(400);
            assertThat(admin.request("DELETE", "/api/v1/admin/agent-clients/" + id, null, true, SAME_ORIGIN).statusCode())
                    .as(id).isEqualTo(400);
            assertThat(admin.request("PUT", "/api/v1/agent-clients/" + id + "/kill-switch", switchBody(), true, Map.of())
                    .statusCode()).as(id).isEqualTo(400);
        }
        HttpResponse<String> response = admin.get("/api/v1/admin/agent-clients/reports");
        C12.assertResponse("GET", ONE, response);
        assertThat(response.statusCode()).isEqualTo(400);
        assertThat(GATEWAY.getAllServeEvents()).isEmpty();
    }

    @Test
    void anAgentOutsideTheClosedSchemaIsAnUpstreamFailure() {
        TestBrowser admin = admin();
        ObjectNode extra = (ObjectNode) agent().deepCopy();
        extra.put("clientSecret", "x");
        ObjectNode destructive = (ObjectNode) agent().deepCopy();
        destructive.put("maxRisk", "DESTRUCTIVE");
        ObjectNode noOwner = (ObjectNode) agent().deepCopy();
        noOwner.remove("ownerSub");
        ObjectNode badId = (ObjectNode) agent().deepCopy();
        badId.put("clientId", "reports");

        for (ObjectNode view : List.of(extra, destructive, noOwner, badId)) {
            stub("GET", GATEWAY_ONE, 200, view.toString(), "ETag", ETAG);
            assertThat(admin.get(path(ONE)).statusCode()).as(view.toString()).isEqualTo(503);
        }
        stub("GET", GATEWAY_LIST, 200, "{\"agents\":[]}");
        assertThat(admin.get(LIST).statusCode()).isEqualTo(503);
    }

    @Test
    void aSuspendedAgentKeepsItsSuspensionFieldsAndNeutralizesTheReason() {
        ObjectNode suspended = (ObjectNode) agent().deepCopy();
        suspended.put("status", "suspended");
        suspended.put("suspendedBy", "3c1d6b7e-5a43-4f49-9d4f-0a7b1a1f2c11");
        suspended.put("suspendedAt", "2026-11-21T14:30:00Z");
        suspended.put("suspendReason", "Unexpected\u202Evolume");
        suspended.put("keyRotatedAt", "2026-11-22T08:00:00Z");
        stub("GET", GATEWAY_ONE, 200, suspended.toString(), "ETag", ETAG);

        HttpResponse<String> response = admin().get(path(ONE));

        assertThat(response.statusCode()).isEqualTo(200);
        JsonNode shown = JSON.readTree(response.body());
        assertThat(shown.get("status").asString()).isEqualTo("suspended");
        assertThat(shown.get("keyRotatedAt").asString()).isEqualTo("2026-11-22T08:00:00Z");
        assertThat(shown.get("suspendReason").asString()).isEqualTo("Unexpected<U+202E>volume");
    }

    @Test
    void anAdministrationBodyOverTheLimitIsRefusedBeforeItIsRead() {
        String huge = "{\"reason\":\"" + "x".repeat(70 * 1024) + "\"}";

        HttpResponse<String> response = admin().request("PUT", path(SWITCH), huge, true, Map.of());

        assertThat(response.statusCode()).isEqualTo(400);
        assertThat(sent(GATEWAY_SWITCH)).isEmpty();
    }
}
