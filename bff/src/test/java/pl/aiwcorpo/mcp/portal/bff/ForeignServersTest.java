package pl.aiwcorpo.mcp.portal.bff;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.anyRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.request;
import static com.github.tomakehurst.wiremock.client.WireMock.urlPathEqualTo;
import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.InputStream;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;

import pl.aiwcorpo.mcp.portal.bff.support.TestBrowser;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Foreign servers of the connector (C12 over C5): the shape of the bodies that go in, the refusals of the gateway that come
 * back (the vectors of {@code foreign-server}), the fresh MFA, and the view with what the connector reported.
 */
class ForeignServersTest extends PortalHarness {

    private static final String ETAG = "\"Zx8Tq2LmWk93vNpA\"";
    private static final String FOREIGN_SERVERS = "/api/v1/admin/foreign-servers";
    private static final String FOREIGN_SERVER = "/api/v1/admin/foreign-servers/{serverId}";
    private static final String SERVERS = "/api/v1/admin/servers";
    private static final String UPSTREAM_ADD = "/admin/v1/foreign-servers";
    private static final String UPSTREAM_ONE = "/admin/v1/foreign-servers/mcp-wiki";
    private static final String ONE = "/api/v1/admin/foreign-servers/mcp-wiki";

    @AfterEach
    void defaultStubs() {
        GATEWAY.resetToDefaultMappings();
        GATEWAY.resetRequests();
    }

    private TestBrowser admin() {
        TestBrowser browser = login(CAROL, Instant.now());
        browser.get("/api/v1/me");
        return browser;
    }

    private TestBrowser adminWithStaleLogin() {
        TestBrowser browser = login(CAROL, Instant.now().minus(Duration.ofHours(2)));
        browser.get("/api/v1/me");
        return browser;
    }

    private static void stub(String method, String path, int status, String body) {
        GATEWAY.stubFor(request(method, urlPathEqualTo(path)).atPriority(1).willReturn(aResponse().withStatus(status)
                .withHeader("Content-Type", "application/json").withHeader("ETag", ETAG).withBody(body)));
    }

    /** The view of the example with what the connector reported after its first push, as the gateway shows it. */
    private static ObjectNode reportedView() {
        ObjectNode view = (ObjectNode) C12.responseExample("GET", FOREIGN_SERVER, 200, "wiki").deepCopy();
        view.set("foreign", JSON.readTree("{\"status\":\"ok\",\"checkedAt\":\"2026-11-27T09:30:00Z\",\"certificate\":"
                + "{\"fingerprint\":\"sha256:3b556e5421d66b7508742a96b309dc4c404075d02797d8fe5b38d76d1c870d14\","
                + "\"subject\":\"CN=wiki.corp.local\",\"issuer\":\"CN=Corp Issuing CA 2\",\"sans\":[\"wiki.corp.local\"],"
                + "\"notAfter\":\"2027-03-01T12:00:00Z\",\"validatesAsCa\":true}}"));
        view.set("catalog", JSON.readTree("{\"status\":\"ready\",\"builtAt\":\"2026-11-27T09:30:02Z\",\"skipped\":0}"));
        return view;
    }

    /** The add of the example with one more field, given as JSON text. */
    private static String addWith(String field, String json) {
        ObjectNode add = (ObjectNode) C12.requestExample("POST", FOREIGN_SERVERS, "wiki").deepCopy();
        add.set(field, JSON.readTree(json));
        return add.toString();
    }

    private static int upstreamCalls(String path) {
        return GATEWAY.findAll(anyRequestedFor(urlPathEqualTo(path))).size();
    }

    private static List<JsonNode> vectors(String prefix, String kind) throws IOException {
        Resource[] files = new PathMatchingResourcePatternResolver()
                .getResources("classpath*:mcp-contracts/test-vectors/foreign-server/" + prefix + "*.json");
        List<JsonNode> result = new ArrayList<>();
        for (Resource file : files) {
            try (InputStream in = file.getInputStream()) {
                ObjectNode vector = (ObjectNode) JSON.readTree(in);
                if (kind.equals(vector.path("kind").asString())) {
                    vector.put("file", file.getFilename());
                    result.add(vector);
                }
            }
        }
        assertThat(result).isNotEmpty();
        return result;
    }

    static Stream<Arguments> addRefusals() throws IOException {
        return vectors("add-", "add").stream().filter(v -> v.get("expected").get("status").asInt() != 201)
                .map(v -> Arguments.of(v.get("file").asString(), v));
    }

    static Stream<Arguments> addAccepted() throws IOException {
        return vectors("add-", "add").stream().filter(v -> v.get("expected").get("status").asInt() == 201)
                .map(v -> Arguments.of(v.get("file").asString(), v));
    }

    static Stream<Arguments> patches() throws IOException {
        return vectors("patch-", "patch").stream().map(v -> Arguments.of(v.get("file").asString(), v));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("addRefusals")
    void aRefusalOfTheGatewayToAddReachesTheBrowserWithItsReasons(String name, JsonNode vector) {
        JsonNode expected = vector.get("expected");
        JsonNode body = vector.get("input").get("body");
        int status = expected.get("status").asInt();
        ObjectNode upstream = JSON.createObjectNode().put("error", expected.get("error").asString());
        for (String field : List.of("reason", "manifestReason", "connectorReason")) {
            if (expected.has(field)) {
                upstream.put(field, expected.get(field).asString());
            }
        }
        stub("POST", UPSTREAM_ADD, status, upstream.toString());

        HttpResponse<String> response = admin().post(FOREIGN_SERVERS, body.toString(), true);

        C12.assertResponse("POST", FOREIGN_SERVERS, response);
        assertThat(response.statusCode()).isEqualTo(status);
        JsonNode shown = JSON.readTree(response.body());
        assertThat(shown.get("error").asString()).isEqualTo(expected.get("error").asString());
        for (String field : List.of("reason", "manifestReason", "connectorReason")) {
            assertThat(shown.has(field)).as(field).isEqualTo(expected.has(field));
            if (expected.has(field)) {
                assertThat(shown.get(field).asString()).isEqualTo(expected.get(field).asString());
            }
        }
        assertThat(JSON.readTree(GATEWAY.findAll(anyRequestedFor(urlPathEqualTo(UPSTREAM_ADD))).getLast().getBodyAsString()))
                .isEqualTo(body);
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("addAccepted")
    void anAddThatTheGatewayAcceptsSendsTheBodyAsItIs(String name, JsonNode vector) {
        JsonNode body = vector.get("input").get("body");
        stub("POST", UPSTREAM_ADD, 201, C12.responseExample("POST", FOREIGN_SERVERS, 201, "wiki").toString());

        HttpResponse<String> response = admin().post(FOREIGN_SERVERS, body.toString(), true);

        C12.assertResponse("POST", FOREIGN_SERVERS, response);
        assertThat(response.statusCode()).isEqualTo(201);
        assertThat(response.headers().firstValue("ETag").orElse("").replace("--gzip", "")).isEqualTo(ETAG);
        assertThat(JSON.readTree(GATEWAY.findAll(anyRequestedFor(urlPathEqualTo(UPSTREAM_ADD))).getLast().getBodyAsString()))
                .isEqualTo(body);
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("patches")
    void aChangeGoesToTheGatewayWhenItsShapeFitsAndNeverWhenTheContractSaysBadRequest(String name, JsonNode vector) {
        JsonNode expected = vector.get("expected");
        JsonNode body = vector.get("input").get("body");
        int status = expected.get("status").asInt();
        String answer = switch (status) {
            case 200 -> C12.responseExample("PATCH", FOREIGN_SERVER, 200, "wiki").toString();
            case 422 -> "{\"error\":\"server_rejected\",\"reason\":\"" + expected.get("reason").asString() + "\"}";
            default -> "{\"error\":\"invalid_request\"}";
        };
        stub("PATCH", UPSTREAM_ONE, status, answer);

        HttpResponse<String> response = admin().request("PATCH", ONE, body.toString(), true, Map.of("If-Match", ETAG));

        C12.assertResponse("PATCH", FOREIGN_SERVER, response);
        assertThat(response.statusCode()).isEqualTo(status);
        if (status == 422) {
            assertThat(JSON.readTree(response.body()).get("reason").asString()).isEqualTo(expected.get("reason").asString());
        }
        if (status != 400) {
            assertThat(JSON.readTree(GATEWAY.findAll(anyRequestedFor(urlPathEqualTo(UPSTREAM_ONE))).getLast()
                    .getBodyAsString())).isEqualTo(body);
        } else {
            assertThat(upstreamCalls(UPSTREAM_ONE)).as("a body outside the schema never goes upstream").isZero();
        }
    }

    @Test
    void theViewShowsWhatTheConnectorReportedAndNeverTheValueOfDiscovery() {
        TestBrowser admin = admin();
        ObjectNode withDiscovery = reportedView();
        withDiscovery.putObject("discovery").put("headerName", "Api-Key").put("credentialRef", "wiki-discovery");
        stub("GET", UPSTREAM_ONE, 200, withDiscovery.toString());

        HttpResponse<String> response = admin.get(ONE);

        C12.assertResponse("GET", FOREIGN_SERVER, response);
        assertThat(response.statusCode()).isEqualTo(200);
        JsonNode shown = JSON.readTree(response.body());
        assertThat(shown).isEqualTo(withDiscovery);
        assertThat(shown.get("foreign").get("status").asString()).isEqualTo("ok");
        assertThat(shown.get("foreign").get("certificate").get("validatesAsCa").asBoolean()).isTrue();
        assertThat(shown.get("catalog").get("status").asString()).isEqualTo("ready");
        assertThat(shown.get("discovery").has("value")).isFalse();
    }

    @Test
    void theNumberOfNamesThatTheGatewayKeepsNextToTheCertificateIsAcceptedAndNotPassedOn() {
        ObjectNode view = reportedView();
        ((ObjectNode) view.get("foreign").get("certificate")).put("sanCount", 3);
        stub("GET", UPSTREAM_ONE, 200, view.toString());

        HttpResponse<String> response = admin().get(ONE);

        C12.assertResponse("GET", FOREIGN_SERVER, response);
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(response.body()).get("foreign").get("certificate").has("sanCount")).isFalse();

        ((ObjectNode) view.get("foreign").get("certificate")).put("sanCount", "three");
        stub("GET", UPSTREAM_ONE, 200, view.toString());
        assertThat(admin().get(ONE).statusCode()).as("a count that is no number").isEqualTo(503);
        ((ObjectNode) view.get("foreign").get("certificate")).put("sanCount", 3).put("other", true);
        stub("GET", UPSTREAM_ONE, 200, view.toString());
        assertThat(admin().get(ONE).statusCode()).as("any other extra field").isEqualTo(503);
    }

    @Test
    void beforeTheFirstPushTheConnectorBlocksAreNull() {
        ObjectNode view = reportedView();
        view.putNull("lastPushAt").putNull("foreign").putNull("catalog");
        stub("GET", UPSTREAM_ONE, 200, view.toString());

        HttpResponse<String> response = admin().get(ONE);

        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(response.body()).get("foreign").isNull()).isTrue();
    }

    @Test
    void aViewThatBreaksTheClosedSchemaIsNotShown() {
        TestBrowser admin = admin();
        String view = reportedView().toString();
        for (String broken : List.of(view.replace("mcp-wiki", "mcp-gateway"),
                view.replace("\"status\":\"ok\"", "\"status\":\"fine\""),
                view.replace("\"status\":\"ready\"", "\"status\":\"done\""),
                view.replace("\"mode\":\"user-secret\"", "\"mode\":\"password\""),
                view.replace("\"skipped\":0", "\"skipped\":-1"),
                view.replace("3f0c2a9e-4d4b-4c51-9a53-1e0f0c7d2b11", "not-an-id"),
                view.replace("\"limits\":{}", "\"limits\":{\"maxConcurrentCalls\":\"many\"}"),
                view.replace("\"resources\":{}", "\"resources\":{\"include\":[\"a\",\"a\"]}"),
                view.replace("\"foreignUrl\":\"https://wiki.corp.local/mcp\",\"allowPlainHttp\"",
                        "\"discovery\":{\"headerName\":\"Api-Key\",\"credentialRef\":\"x\",\"value\":\"s\"},\"foreignUrl\":\"https://wiki.corp.local/mcp\",\"allowPlainHttp\""),
                view.replace("}", ",\"secret\":\"x\"}"))) {
            stub("GET", UPSTREAM_ONE, 200, broken);
            assertThat(admin.get(ONE).statusCode()).as(broken).isEqualTo(503);
        }
    }

    @Test
    void aForeignServerAndANativeOneAreInTheSameListAndAServerWithoutACredentialPassesTheCheck() {
        ObjectNode foreign = (ObjectNode) C12.responseExample("POST", FOREIGN_SERVERS, 201, "wiki").deepCopy();
        ((ObjectNode) foreign.get("credential")).removeAll().put("required", false).putArray("acceptedTypes");
        ((ObjectNode) foreign.get("foreign")).put("authMode", "none");
        JsonNode native1 = C12.responseExample("POST", SERVERS, 201, "notes");
        stub("GET", "/admin/v1/servers", 200, JSON.createArrayNode().add(native1).add(foreign).toString());

        HttpResponse<String> response = admin().get(SERVERS);

        C12.assertResponse("GET", SERVERS, response);
        assertThat(response.statusCode()).isEqualTo(200);
        JsonNode list = JSON.readTree(response.body());
        assertThat(list).hasSize(2);
        assertThat(list.get(0).has("kind")).isFalse();
        assertThat(list.get(1).get("kind").asString()).isEqualTo("foreign");
        assertThat(list.get(1).get("credential").has("type")).isFalse();
    }

    private static String urlOfLength(String scheme, int length) {
        return scheme + "wiki.corp.local/" + "a".repeat(length - scheme.length() - "wiki.corp.local/".length());
    }

    @Test
    void anAddGoesOnWithAnAddressOfTheLongestAllowedLengthAndNeverWithOneMoreCharacter() {
        TestBrowser admin = admin();
        stub("POST", UPSTREAM_ADD, 201, C12.responseExample("POST", FOREIGN_SERVERS, 201, "wiki").toString());
        for (String scheme : List.of("http://", "https://")) {
            int before = upstreamCalls(UPSTREAM_ADD);
            String longest = addWith("foreignUrl", JSON.writeValueAsString(urlOfLength(scheme, 255)));
            assertThat(admin.post(FOREIGN_SERVERS, longest, true).statusCode()).as(scheme + "255").isEqualTo(201);
            assertThat(upstreamCalls(UPSTREAM_ADD)).isEqualTo(before + 1);

            String tooLong = addWith("foreignUrl", JSON.writeValueAsString(urlOfLength(scheme, 256)));
            assertThat(admin.post(FOREIGN_SERVERS, tooLong, true).statusCode()).as(scheme + "256").isEqualTo(400);
            assertThat(upstreamCalls(UPSTREAM_ADD)).isEqualTo(before + 1);
        }
    }

    @Test
    void theListShowsAForeignServerWithAnAddressOfTheLongestAllowedLengthAndRefusesOneMoreCharacter() {
        TestBrowser admin = admin();
        JsonNode native1 = C12.responseExample("POST", SERVERS, 201, "notes");
        for (String scheme : List.of("http://", "https://")) {
            ObjectNode foreign = (ObjectNode) C12.responseExample("POST", FOREIGN_SERVERS, 201, "wiki").deepCopy();
            ((ObjectNode) foreign.get("foreign")).put("foreignUrl", urlOfLength(scheme, 255));
            stub("GET", "/admin/v1/servers", 200, JSON.createArrayNode().add(native1).add(foreign).toString());
            assertThat(admin.get(SERVERS).statusCode()).as(scheme + "255").isEqualTo(200);

            ((ObjectNode) foreign.get("foreign")).put("foreignUrl", urlOfLength(scheme, 256));
            stub("GET", "/admin/v1/servers", 200, JSON.createArrayNode().add(native1).add(foreign).toString());
            assertThat(admin.get(SERVERS).statusCode()).as(scheme + "256").isNotEqualTo(200);
        }
    }

    @Test
    void aCredentialThatBreaksItsOwnRulesIsNotShown() {
        TestBrowser admin = admin();
        ObjectNode server = (ObjectNode) C12.responseExample("POST", FOREIGN_SERVERS, 201, "wiki").deepCopy();
        for (String credential : List.of("{\"required\":true,\"acceptedTypes\":[]}",
                "{\"required\":false,\"acceptedTypes\":[],\"type\":\"user-secret\"}",
                "{\"required\":false,\"acceptedTypes\":[\"user-secret\"]}")) {
            ObjectNode broken = (ObjectNode) server.deepCopy();
            broken.set("credential", JSON.readTree(credential));
            stub("GET", "/admin/v1/servers/mcp-wiki", 200, broken.toString());
            assertThat(admin.get(SERVERS + "/mcp-wiki").statusCode()).as(credential).isEqualTo(503);
        }
    }

    @Test
    void onlyABodyThatFitsTheSchemasIsSentOn() {
        TestBrowser admin = admin();
        String add = C12.requestExample("POST", FOREIGN_SERVERS, "wiki").toString();
        List<String> bad = List.of("{}", "[]", "not json",
                add.replace("\"system\":\"wiki\",", ""),
                add.replace("\"system\":\"wiki\"", "\"system\":\"Wiki\""),
                add.replace("https://wiki.corp.local/mcp", "https://wiki.corp.local/mcp?a=b"),
                add.replace("https://wiki.corp.local/mcp", "ftp://wiki.corp.local/mcp"),
                add.replace("https://wiki.corp.local/mcp", "https://wiki.corp.local/mcp#top"),
                addWith("unknown", "1"),
                add.replace("\"mode\":\"user-secret\"", "\"mode\":\"password\""),
                add.replace("\"name\":\"Authorization\"", "\"name\":1"),
                addWith("allowPlainHttp", "\"yes\""),
                addWith("adoptServer", "1"),
                addWith("tools", "{\"stripPrefix\":\"wiki prefix\"}"),
                addWith("limits", "{\"maxConcurrentCalls\":\"8\"}"),
                addWith("discovery", "null"),
                addWith("resourceTemplates", "{\"variables\":{\"page\":{\"path\":{\"pattern\":\"[a-z]+\",\"maxLength\":9}}}}"),
                addWith("prompts", "{\"arguments\":{\"p\":{\"a\":{\"pattern\":\"^a$\",\"maxLength\":9000}}}}"),
                addWith("resources", "{\"include\":[\"a\",\"a\"]}"));
        for (String body : bad) {
            HttpResponse<String> response = admin.post(FOREIGN_SERVERS, body, true);
            C12.assertResponse("POST", FOREIGN_SERVERS, response);
            assertThat(response.statusCode()).as(body).isEqualTo(400);
        }
        assertThat(upstreamCalls(UPSTREAM_ADD)).isZero();

        for (String patch : List.of("{}", "{\"system\":\"other\"}", "{\"foreignUrl\":\"https://x.corp.local/mcp\"}",
                "{\"allowPlainHttp\":true}", "{\"adoptServer\":true}", "{\"enabled\":\"no\"}", "{\"discovery\":{}}",
                "{\"auth\":{\"mode\":\"none\",\"noneAcknowledged\":\"yes\"}}")) {
            HttpResponse<String> response = admin.request("PATCH", ONE, patch, true, Map.of("If-Match", ETAG));
            assertThat(response.statusCode()).as(patch).isEqualTo(400);
        }
        assertThat(upstreamCalls(UPSTREAM_ONE)).isZero();
    }

    @Test
    void discoveryCanBeRemovedByAChangeButNotByAnAdd() {
        TestBrowser admin = admin();
        stub("PATCH", UPSTREAM_ONE, 200, C12.responseExample("PATCH", FOREIGN_SERVER, 200, "wiki").toString());

        HttpResponse<String> removal = admin.request("PATCH", ONE, "{\"discovery\":null}", true, Map.of("If-Match", ETAG));
        assertThat(removal.statusCode()).isEqualTo(200);

        assertThat(admin.post(FOREIGN_SERVERS, addWith("discovery", "null"), true).statusCode()).isEqualTo(400);
    }

    @Test
    void addingAndChangingNeedAFreshMfaExceptForABodyThatOnlySwitchesTheServerOff() {
        TestBrowser stale = adminWithStaleLogin();
        stub("POST", UPSTREAM_ADD, 201, C12.responseExample("POST", FOREIGN_SERVERS, 201, "wiki").toString());
        stub("PATCH", UPSTREAM_ONE, 200, C12.responseExample("PATCH", FOREIGN_SERVER, 200, "wiki").toString());
        Map<String, String> page = Map.of("If-Match", ETAG, "Referer", "https://mcp-gateway.internal/admin/servers");

        HttpResponse<String> add = stale.post(FOREIGN_SERVERS, C12.requestExample("POST", FOREIGN_SERVERS, "wiki").toString(),
                true, Map.of("Referer", "https://mcp-gateway.internal/admin/servers"));
        C12.assertResponse("POST", FOREIGN_SERVERS, add);
        assertThat(add.statusCode()).isEqualTo(401);
        assertThat(JSON.readTree(add.body()).get("error").asString()).isEqualTo("step_up_required");

        for (String body : List.of("{\"enabled\":true}", "{\"tools\":{\"include\":[\"search_pages\"]}}",
                "{\"enabled\":false,\"limits\":{}}",
                "{\"auth\":{\"mode\":\"none\",\"noneAcknowledged\":true,\"noneAgentsAllowed\":true}}")) {
            HttpResponse<String> response = stale.request("PATCH", ONE, body, true, page);
            C12.assertResponse("PATCH", FOREIGN_SERVER, response);
            assertThat(response.statusCode()).as(body).isEqualTo(401);
            assertThat(JSON.readTree(response.body()).get("stepUpUrl").asString())
                    .isEqualTo("/api/v1/auth/login?stepUp=true&returnPath=/admin/servers");
        }
        assertThat(upstreamCalls(UPSTREAM_ADD)).isZero();
        assertThat(upstreamCalls(UPSTREAM_ONE)).isZero();

        HttpResponse<String> disable = stale.request("PATCH", ONE, "{\"enabled\":false}", true, page);
        C12.assertResponse("PATCH", FOREIGN_SERVER, disable);
        assertThat(disable.statusCode()).isEqualTo(200);
        assertThat(upstreamCalls(UPSTREAM_ONE)).isEqualTo(1);
    }

    @Test
    void aChangeNeedsItsIfMatchAndTheGatewaysStaleTagIs412() {
        TestBrowser admin = admin();
        stub("PATCH", UPSTREAM_ONE, 412, "{\"error\":\"precondition_failed\"}");

        HttpResponse<String> missing = admin.request("PATCH", ONE, "{\"enabled\":false}", true, Map.of());
        C12.assertResponse("PATCH", FOREIGN_SERVER, missing);
        assertThat(missing.statusCode()).isEqualTo(428);
        HttpResponse<String> malformed = admin.request("PATCH", ONE, "{\"enabled\":false}", true, Map.of("If-Match", "W/1"));
        assertThat(malformed.statusCode()).isEqualTo(400);
        assertThat(upstreamCalls(UPSTREAM_ONE)).isZero();

        HttpResponse<String> stale = admin.request("PATCH", ONE, "{\"enabled\":false}", true, Map.of("If-Match", ETAG));
        C12.assertResponse("PATCH", FOREIGN_SERVER, stale);
        assertThat(stale.statusCode()).isEqualTo(412);
    }

    @Test
    void aServerOfAnotherKindIsNotFoundAndAMalformedIdIsABadRequest() {
        TestBrowser admin = admin();
        stub("GET", "/admin/v1/foreign-servers/mcp-notes", 404, "{\"error\":\"not_found_or_denied\"}");

        HttpResponse<String> native1 = admin.get("/api/v1/admin/foreign-servers/mcp-notes");
        C12.assertResponse("GET", FOREIGN_SERVER, native1);
        assertThat(native1.statusCode()).isEqualTo(404);

        HttpResponse<String> malformed = admin.get("/api/v1/admin/foreign-servers/notes");
        C12.assertResponse("GET", FOREIGN_SERVER, malformed);
        assertThat(malformed.statusCode()).isEqualTo(400);
        assertThat(upstreamCalls("/admin/v1/foreign-servers/notes")).isZero();
    }

    @Test
    void theMessageOfARefusalIsNeutralizedAndCut() {
        stub("POST", UPSTREAM_ADD, 422, "{\"error\":\"server_rejected\",\"reason\":\"manifest_invalid\","
                + "\"manifestReason\":\"foreign_manifest_mismatch\",\"message\":\"the manifest\\u202e names another system\"}");

        HttpResponse<String> response = admin().post(FOREIGN_SERVERS, C12.requestExample("POST", FOREIGN_SERVERS, "wiki").toString(),
                true);

        assertThat(response.statusCode()).isEqualTo(422);
        String message = JSON.readTree(response.body()).get("message").asString();
        assertThat(message).doesNotContain("‮").contains("names another system");
    }
}
