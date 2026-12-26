"""Tests for blastospec_coverage.py. Run: python3 scripts/test_blastospec_coverage.py"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
import blastospec_coverage as coverage

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts" / "blastospec_coverage.py"


# One table for three groups. Only tenants have a resource route and only licenses have actions.
ROUTER = '''
function named(part: Route, operation: string): Route {
    return { operation: operation, id: part.id };
}
function change(method: string, part: Route): string {
    if (part.group === "") { return "missing"; }
    if (part.id === "") { return method === "GET" ? part.group + ".list" : "missing"; }
    if (part.group === "licenses") {
        return method === "POST" && part.action !== "" ? "licenses." + part.action : "missing";
    }
    return method === "PATCH" && part.action === "" ? "tenants.update" : "missing";
}
export function resolve(method: string, path: string): Route {
    const rest = path.startsWith("/api/v1/admin/") ? path.stripPrefix("/api/v1/admin/") : path.stripPrefix("/api/admin/");
    if (path.startsWith("/api/v1/") && !rest.startsWith("tenants")) { return { operation: "missing" }; }
    const part = record(rest, "tenants licenses", "extend status");
    return named(part, change(method, part));
}
'''
ROUTER_PATHS = {
    "/api/admin/tenants", "/api/admin/tenants/{}", "/api/v1/admin/tenants", "/api/v1/admin/tenants/{}",
    "/api/admin/licenses", "/api/admin/licenses/{}/extend", "/api/admin/licenses/{}/status",
}

# The public signup paths. Each one is served under both mounts.
SIGNUP = '''
export function signupPath(path: string): string {
    const rest = path.startsWith("/api/v1/") ? path.stripPrefix("/api/v1/") : path.stripPrefix("/api/");
    if (rest === "waitlist") { return "waitlist"; }
    return rest === "invites/validate" ? "validate" : "";
}
'''
SIGNUP_PATHS = {"/api/waitlist", "/api/v1/waitlist", "/api/invites/validate", "/api/v1/invites/validate"}


def found(source):
    return {(method + " " + path).strip() for method, path in coverage.blasto_routes(source)}


class BlastoRoutes(unittest.TestCase):
    def test_absolute_routes(self):
        cases = {
            '@GET("/reports")': "GET /reports",
            '@post("/api/reports")': "POST /api/reports",
            'if (action === "PUT /api/reports") {}': "PUT /api/reports",
            'if (action === "GET /device") {}': "GET /device",
            'if (path == "/api/reports") {}': "/api/reports",
            'if (path === "/reports") {}': "/reports",
            'if (url.pathname === "/reports") {}': "/reports",
            'return `/icons/${name}.svg` === path;': "/icons/${name}.svg",
            'const paths = ["/api/reports"];': "/api/reports",
        }
        for source, route in cases.items():
            with self.subTest(source):
                self.assertIn(route, found(source))

    def test_match_arms(self):
        source = 'match (path) { "/api/a" => one(), "/b" | "/c" => two(), _ => none() }'
        self.assertEqual(found(source), {"/api/a", "/b", "/c"})

    def test_prefixes(self):
        source = '''
            if (path.startsWith("/api/v1/files/")) {}
            if (action.startsWith("POST /api/totp/")) {}
            const file = action.stripPrefix("GET packages/");
            if (value.startsWith("https://") || value.startsWith("bearer ")) {}
        '''
        self.assertEqual(found(source), {"/api/v1/files/*", "POST /api/totp/*", "GET packages/*"})

    def test_relative_tables(self):
        self.assertEqual(found('if (key === "POST audit/:id/undo") {}'), {"POST audit/:id/undo"})
        self.assertEqual(found('if (rest === "invites/redeem" || rest === "") {}'), {"invites/redeem"})

    def test_relative_paths_are_joined_to_every_mount(self):
        self.assertEqual(found(SIGNUP), {"/api/*", "/api/v1/*"} | SIGNUP_PATHS)

    def test_table_is_joined_to_the_mount_of_the_bridge_that_calls_it(self):
        source = '''
function trustRoute(key: string): string { return key === "GET usage" ? "usage" : ""; }
function file(action: string): string { return action.stripPrefix("GET packages/"); }
function run(op: string, a: string[]): string {
    if (op === "trust.route") { return trustRoute(a[0]); }
    if (op === "installer.file") { return file(a[0]); }
    return "";
}'''
        bridge = coverage.bridge_mounts([
            'const key = url.pathname.slice("/api/admin/trust/".length); read("trust.route", key);',
            'const action = url.pathname.replace("/api/v1/installer/", ""); call("installer.file", action);',
            'const other = url.pathname.slice("/api/other/".length); call("other.route", other);',
        ])
        self.assertEqual(set(coverage.blasto_routes(source, bridge)),
                         {("GET", "/api/admin/trust/usage"), ("GET", "/api/v1/installer/packages/*")})
        self.assertEqual(found(source), {"GET usage", "GET packages/*"})

    def test_record_table_without_a_mount_is_relative(self):
        self.assertEqual(found('const row = record(rest.stripPrefix("billing/"), "products deals", "none");'),
                         {"billing/products", "billing/products/{}", "billing/deals", "billing/deals/{}"})
        self.assertEqual(found('const part = record(rest, "tenants", "extend status");'),
                         {"tenants", "tenants/{}", "tenants/{}/extend", "tenants/{}/status"})

    def test_record_table_expands_to_the_paths_the_router_serves(self):
        self.assertEqual(set(coverage.record_routes(ROUTER)), ROUTER_PATHS)

    def test_record_table_that_cannot_be_run_keeps_every_path(self):
        full = {"/api/admin/" + p for p in ["tenants", "tenants/{}", "tenants/{}/extend"]}
        mount = 'const rest = path.stripPrefix("/api/admin/"); const part = record(rest, "tenants", "extend"); '
        for source in ["function resolve(method: string, path: string): Route { " + mount + "return elsewhere(method, part); }",
                       "function resolve(method: string, path: string): Route { " + mount + "while (true) {} }",
                       "function resolve(request: Request): Route { " + mount + "return part; }",
                       # No path reaches the group, so the run says nothing about it.
                       "function resolve(method: string, path: string): Route { " + mount + "return part; }"]:
            with self.subTest(source):
                self.assertEqual(set(coverage.record_routes(source)), full)

    def test_comments_and_assertions_are_not_routes(self):
        source = '''
            /// Answers "GET /api/comment".
            /* path === "/api/block" */
            const link = "https://example.test"; if (path === "/api/real") {}
test(command("route.resolve", ["GET", "/api/absent; still a string"]) ===
    "missing /api/absent");
test(route("GET /api/absent") === "missing");
if (path === "/api/after") {}
        '''
        self.assertEqual(found(source), {"/api/real", "/api/after"})

    def test_repository_route_tables_are_scanned(self):
        routes = coverage.code_routes(REPO)
        for route in ["GET /device", "GET /api/admin/overview", "/api/v1/installer/*", "POST /api/admin/trust/approvals/{}/approve", "/api/admin/tenants/{}",
                      "/api/admin/invoices/{}", "/api/admin/invoices/{}/mark-paid", "/api/admin/billing/deals/{}", "/api/v1/admin/invites/{}/revoke"]:
            with self.subTest(route):
                self.assertTrue(routes.get(route, "").endswith(".blasto"))

    def test_repository_spec_must_list_every_record_path(self):
        spec = coverage.spec_paths("\n".join(coverage.read(f) for f in coverage.spec_files(REPO)))
        paths = set(coverage.record_routes(coverage.blasto_code(coverage.read(REPO / "blasto/routes.blasto"))))
        self.assertLessEqual({"/api/admin/tenants/{}", "/api/admin/invoices/{}", "/api/admin/codes/{}"}, paths)
        # These combinations are in the tables, but the router answers "missing".
        self.assertFalse(paths & {"/api/admin/licenses/{}", "/api/admin/tenants/{}/extend", "/api/v1/admin/tenants"})
        routes = coverage.code_routes(REPO)
        for path in sorted(paths):
            with self.subTest(path):
                self.assertIn(path, routes)
                self.assertTrue(coverage.listed(path, spec))
                self.assertFalse(coverage.listed(path, spec - {path}))

    def test_repository_relative_routes_need_every_mounted_path(self):
        spec = coverage.spec_paths("\n".join(coverage.read(f) for f in coverage.spec_files(REPO)))
        routes = coverage.code_routes(REPO)
        # No route may stay relative, because then nothing says which spec entry covers it.
        self.assertEqual([r for r in routes if not r.rpartition(" ")[2].startswith("/")], [])
        self.assertEqual([r for r in routes if not coverage.listed(r, spec)], [])

        def gaps(*removed):
            self.assertLessEqual(set(removed), spec)
            return {r for r in routes if not coverage.listed(r, spec - set(removed))}

        self.assertIn("/api/admin/waitlist", spec)
        self.assertEqual(gaps("/api/waitlist", "/api/v1/waitlist"), {"/api/waitlist", "/api/v1/waitlist"})
        for path in ["waitlist", "invites/validate", "invites/redeem"]:
            for mount in ["/api/", "/api/v1/"]:
                with self.subTest(mount + path):
                    self.assertEqual(gaps(mount + path), {mount + path})
        # /api/admin/audit and the Core path /api/trust/audit are other endpoints.
        self.assertEqual(gaps("/api/admin/trust/audit"), {"GET /api/admin/trust/audit"})
        self.assertEqual(gaps("/api/v1/installer/packages/{}"), {"GET /api/v1/installer/packages/*"})
        # The versioned alias answers "missing" for invoices.
        self.assertNotIn("/api/v1/admin/invoices", routes)


class Enforcement(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.write("CLAUDE.md", "Read spec/service.blastospec.")
        self.write("AGENTS.md", "Read spec/service.blastospec.")
        self.write(coverage.SETTINGS_FILE, (REPO / coverage.SETTINGS_FILE).read_text(encoding="utf-8"))
        self.spec("/api/listed")

    def write(self, name, text):
        file = self.root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")

    def spec(self, *paths):
        self.write("spec/service.blastospec", json.dumps({"endpoints": [{"method": "GET", "path": p} for p in paths]}))

    def check(self, **variables):
        env = {k: v for k, v in os.environ.items() if not k.startswith("BLASTOSPEC_") and k != "GITHUB_ACTIONS"}
        done = subprocess.run([sys.executable, str(SCRIPT), "--root", str(self.root)], env={**env, **variables}, capture_output=True, text=True)
        return done.returncode, done.stdout

    def test_repository_requires_coverage_and_spec(self):
        level = json.loads((REPO / coverage.SETTINGS_FILE).read_text(encoding="utf-8"))
        self.assertEqual((level["coverage_check"], level["require_spec"]), ("required", "required"))

    def test_listed_route_passes(self):
        self.write("blasto/routes.blasto", 'if (action === "GET /api/listed") {}')
        # The workflow passes unset repository variables as empty strings.
        self.assertEqual(self.check(BLASTOSPEC_COVERAGE_CHECK="", BLASTOSPEC_REQUIRE_SPEC="")[0], 0)

    def test_unlisted_routes_fail(self):
        for source in ['if (action === "GET /api/extra") {}', 'if (action === "GET /extra") {}', 'if (path.startsWith("/api/extra/")) {}',
                       'const part = record(rest, "extra", "none");']:
            with self.subTest(source):
                self.write("blasto/routes.blasto", source)
                code, output = self.check()
                self.assertEqual(code, 1, output)
                self.assertIn("extra", output)
                self.assertIn("(blasto/routes.blasto) is not listed", output)

    def test_unlisted_command_fails(self):
        self.write("blasto/help.blasto", "const help = `\n  blasto extra\n`;")
        code, output = self.check()
        self.assertEqual(code, 1, output)
        self.assertIn("CLI command 'blasto extra'", output)

    def test_relative_route_needs_an_entry_under_a_mount(self):
        self.write("blasto/routes.blasto", 'if (path.startsWith("/api/admin/trust/")) {}')
        self.write("blasto/trust.blasto", 'if (key === "GET usage") {}')
        # The same path on a consumed service is not an entry for this one.
        self.spec("/api/admin/trust/audit", "/api/trust/usage")
        self.assertEqual(self.check()[0], 1)
        self.spec("/api/admin/trust/usage")
        self.assertEqual(self.check()[0], 0)

    def test_same_suffix_under_another_mount_is_not_an_entry(self):
        self.write("blasto/routes.blasto", SIGNUP)
        self.spec("/api/admin/waitlist", *SIGNUP_PATHS)
        code, output = self.check()
        self.assertEqual(code, 0, output)
        for missing in [{"/api/waitlist", "/api/v1/waitlist"}, *({path} for path in sorted(SIGNUP_PATHS))]:
            with self.subTest(missing):
                self.spec("/api/admin/waitlist", *(SIGNUP_PATHS - missing))
                code, output = self.check()
                self.assertEqual(code, 1, output)
                for path in SIGNUP_PATHS:
                    self.assertEqual(f"error: {path} (blasto/routes.blasto) is not listed" in output, path in missing, output)

    def test_unclear_mount_fails_even_when_every_mount_lists_the_path(self):
        self.write("blasto/routes.blasto", 'if (path.startsWith("/api/a/")) {}\nif (path.startsWith("/api/b/")) {}')
        self.spec("/api/a/x", "/api/b/x")
        for source in ['if (rest === "x") {}', 'if (key === "GET x") {}']:
            with self.subTest(source):
                self.write("blasto/table.blasto", source)
                code, output = self.check()
                self.assertEqual(code, 1, output)
                self.assertIn("The prefix it is mounted under is unclear.", output)

    def test_each_record_path_needs_its_own_entry(self):
        self.write("blasto/routes.blasto", ROUTER)
        self.spec("/api/v1/other", *ROUTER_PATHS)
        code, output = self.check()
        self.assertEqual(code, 0, output)
        for path in sorted(ROUTER_PATHS):
            with self.subTest(path):
                self.spec("/api/v1/other", *(ROUTER_PATHS - {path}))
                code, output = self.check()
                self.assertEqual(code, 1, output)
                self.assertIn(f"error: {path} (blasto/routes.blasto) is not listed", output)

    def test_missing_spec_or_pointer_fails(self):
        self.write("AGENTS.md", "No pointer.")
        self.assertEqual(self.check()[0], 1)
        self.write("AGENTS.md", "Read spec/service.blastospec.")
        (self.root / "spec/service.blastospec").unlink()
        self.assertEqual(self.check()[0], 1)


if __name__ == "__main__":
    unittest.main()
