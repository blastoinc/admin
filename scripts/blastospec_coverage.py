#!/usr/bin/env python3
"""BlastoSpec coverage check. Reads .blastospec files by default and still reads .json specs.

Usage: python3 scripts/blastospec_coverage.py [--root DIR] [--repos DIR] [--report FILE] [--json]
Each check is off, warn or required. Defaults are warn.
"""
import json
import os
import re
import sys
from pathlib import Path

CHECKS = ["coverage_check", "require_spec", "cross_repo", "scheduled_review", "pr_reminder"]
LEVELS = ["off", "warn", "required"]
SETTINGS_FILE = "blastospec.enforcement.json"
SKIP_DIRS = {".git", "node_modules", "vendor", "target", "build", "dist", "out", "coverage", ".dart_tool", ".build", "Pods", "spec", "docs", "test", "tests", "__pycache__", ".wrangler", "examples", "verification", ".github", "benchmarks"}
SOURCE_EXT = {".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".dart", ".rs", ".swift", ".kt", ".blasto"}
METHODS = "GET|POST|PUT|PATCH|DELETE|WS|HEAD|OPTIONS"
QUOTE = "[\"'\x60]"
STRIP = r"\.stripPrefix\(\s*" + QUOTE + "([^\"'\x60]*)" + QUOTE + r"\s*\)"
INTERP = r"\$(?:\w+|\{(?:[^{}]|\{[^}]*\})*\})"


def arg(name, fallback=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else fallback


def read(path):
    try:
        return Path(path).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def settings(root):
    result = {k: "warn" for k in CHECKS}
    problems = []
    text = read(root / SETTINGS_FILE)
    if text is not None:
        try:
            data = json.loads(text)
            for key in CHECKS:
                if key in data:
                    if data[key] in LEVELS:
                        result[key] = data[key]
                    else:
                        problems.append(f"{SETTINGS_FILE}: {key} must be off, warn or required")
        except ValueError:
            problems.append(f"{SETTINGS_FILE} is not valid JSON")
    # Repository variables on GitHub, Bitbucket and Origin override the file when set.
    for key in CHECKS:
        value = os.environ.get("BLASTOSPEC_" + key.upper(), "").strip().lower()
        if not value:
            continue
        if value in LEVELS:
            result[key] = value
        else:
            problems.append(f"BLASTOSPEC_{key.upper()} must be off, warn or required")
    return result, problems


def walk(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            if Path(name).suffix in SOURCE_EXT and not re.search(r"\.(test|spec)\.[cm]?[jt]s$|_test\.dart$|^test[-_]", name):
                yield Path(dirpath) / name


def spec_files(root):
    spec = root / "spec"
    found = []
    if spec.is_dir():
        for p in sorted(spec.rglob("*")):
            if not p.is_file():
                continue
            if p.name.endswith(".blastospec"):
                found.append(p)
            elif p.name.endswith(".json") and not re.search(r"(results|proposal|candidate)[^/]*\.json$", p.name):
                found.append(p)
    names = set(found)
    # Prefer name.blastospec over name.json when both exist.
    return [p for p in found if not (p.name.endswith(".json") and p.with_suffix(".blastospec") in names)]


def norm(p):
    p = p.split("?")[0]
    p = re.sub(r"\$\{(?:[^{}]|\{[^}]*\})*\}|\$[A-Za-z_][\w.]*|:[A-Za-z_]\w*|\{[^}]*\}|<[^>]*>", "{}", p)
    return p.rstrip("/") or "/"


def spec_paths(text):
    paths = {norm(m) for m in re.findall(r"/(?:api|v1)/[A-Za-z0-9_/:{}絵子$.-]*".replace("絵子", ""), text)}
    for m in re.finditer(r"\b(?:" + METHODS + r") (/\S+)", text):
        paths.add(norm(m.group(1).strip("\"',")))
    for m in re.finditer(r'"path"\s*:\s*"(/[^"\s]*)"', text):
        paths.add(norm(m.group(1)))
    return paths


def blasto_code(text):
    """Drop comments and top-level test(...) assertions, which also name routes that must not exist."""
    string = r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|\x60(?:\\.|[^\x60\\])*\x60'
    text = re.sub(string + r"|//[^\n]*|/\*.*?\*/", lambda m: "" if m.group(0).startswith("/") else m.group(0), text, flags=re.S)
    return re.sub(r"^test\((?:" + string + r"|[^\"'\x60;])*;", "", text, flags=re.M)


class Unsupported(Exception):
    """Blasto source that BlastoRules cannot run."""


class BlastoRules:
    """Runs the part of Blasto that routing functions use: const, if, return and expressions on text.

    Anything else raises Unsupported, and the caller then assumes that the route exists.
    There are no loops, so a run always ends.
    """
    TOKEN = re.compile(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|\x60(?:\\.|[^\x60\\])*\x60|\w+|===|!==|==|!=|&&|\|\||=>|\S', re.S)

    def __init__(self, code):
        self.code = code
        matches = list(self.TOKEN.finditer(code))
        self.tokens = [m.group(0) for m in matches] + [""]
        self.functions = {}
        self.spans = []
        self.bodies = {}
        for i, token in enumerate(self.tokens[:-3]):
            if token != "function" or self.tokens[i + 2] != "(":
                continue
            close = self.closing(i + 2)
            params = [self.tokens[j] for j in range(i + 3, close) if self.tokens[j + 1] == ":" and self.tokens[j - 1] in "(,"]
            start = next((j for j in range(close, len(self.tokens)) if self.tokens[j] == "{"), None)
            if start is None:
                continue
            self.functions[self.tokens[i + 1]] = (params, start)
            end = min(self.closing(start), len(matches) - 1)
            self.spans.append((self.tokens[i + 1], matches[start].start(), matches[end].end()))

    def closing(self, i):
        depth = 0
        for j in range(i, len(self.tokens)):
            depth += (self.tokens[j] in ("(", "{", "[")) - (self.tokens[j] in (")", "}", "]"))
            if depth == 0:
                return j
        return len(self.tokens) - 1

    def enclosing(self, position):
        """The name and source range of the function around a position."""
        return next((span for span in self.spans if span[1] <= position < span[2]), None)

    def mounts(self, name, position):
        """The prefixes that the function around a position strips from a path to get this variable."""
        span = self.enclosing(position)
        source = self.code[span[1]:position] if span else ""
        defined = re.findall(r"\bconst\s+" + name + r"\b[^=;]*=([^;]*);", source)
        return [p for p in re.findall(STRIP, defined[-1]) if p.startswith("/")] if defined else []

    def served(self, position, paths):
        """Leave out the paths that the function around a position answers with "missing" for every method.

        A path that cannot be run is kept. All paths are kept when none is served.
        """
        span = self.enclosing(position)
        return [p for p in paths if span and self.serves(span[0], p.replace("{}", "x"))] or paths

    def serves(self, name, path):
        params = self.functions[name][0]
        if not set(params) <= {"method", "path"}:
            return True
        for method in METHODS.split("|"):
            try:
                result = self.call(name, [{"method": method, "path": path}[p] for p in params])
            except (Unsupported, KeyError, TypeError, AttributeError, ValueError, RecursionError):
                return True
            if not isinstance(result, dict) or result.get("operation") != "missing":
                return True
        return False

    def call(self, name, args):
        if name == "record":
            return self.record(*args)
        if name not in self.functions:
            raise Unsupported(name)
        params, start = self.functions[name]
        if len(params) != len(args):
            raise Unsupported(name)
        if name not in self.bodies:
            self.at = start
            self.bodies[name] = self.block()
        result = self.bodies[name](dict(zip(params, args)))
        return result[0] if result else None

    @staticmethod
    def record(rest, groups, actions):
        parts = rest.split("/")
        group, id_, action = (parts + ["", ""])[:3]
        known = len(parts) <= 3 and group in groups.split(" ") and (len(parts) < 2 or id_ != "") and \
            (len(parts) < 3 or action in actions.split(" "))
        return {"operation": "missing", "open": False, "group": group if known else "", "id": id_ if known else "", "action": action if known else ""}

    # Each parser below returns a function of the local variables. A statement gives (value,) once it returns.
    def take(self, expected=None):
        token = self.tokens[self.at]
        if token == "" or (expected is not None and token != expected):
            raise Unsupported(token)
        self.at += 1
        return token

    def accept(self, *options):
        if self.tokens[self.at] in options:
            return self.take()
        return None

    def block(self):
        self.take("{")
        steps = []
        while not self.accept("}"):
            steps.append(self.statement())

        def run(env):
            env = dict(env)
            return next((result for result in (step(env) for step in steps) if result), None)
        return run

    def statement(self):
        if self.accept("const"):
            name = self.take()
            while not self.accept("="):
                self.take()
            value = self.expression()
            self.take(";")
            return lambda env: env.update({name: value(env)})
        if self.accept("return"):
            value = self.expression()
            self.take(";")
            return lambda env: (value(env),)
        self.take("if")
        self.take("(")
        test = self.expression()
        self.take(")")
        then = self.block()
        other = lambda env: None
        if self.accept("else"):
            other = self.statement() if self.tokens[self.at] == "if" else self.block()
        return lambda env: then(env) if test(env) else other(env)

    def expression(self):
        test = self.either()
        if not self.accept("?"):
            return test
        yes = self.expression()
        self.take(":")
        no = self.expression()
        return lambda env: yes(env) if test(env) else no(env)

    def either(self):
        left = self.both()
        while self.accept("||"):
            left = (lambda a, b: lambda env: a(env) or b(env))(left, self.both())
        return left

    def both(self):
        left = self.equality()
        while self.accept("&&"):
            left = (lambda a, b: lambda env: a(env) and b(env))(left, self.equality())
        return left

    def equality(self):
        left = self.sum()
        while operator := self.accept("===", "==", "!==", "!="):
            left = (lambda a, b, same: lambda env: (a(env) == b(env)) == same)(left, self.sum(), operator[0] == "=")
        return left

    def sum(self):
        left = self.unary()
        while self.accept("+"):
            left = (lambda a, b: lambda env: a(env) + b(env))(left, self.unary())
        return left

    def unary(self):
        if self.accept("!"):
            value = self.unary()
            return lambda env: not value(env)
        value = self.primary()
        while self.accept("."):
            name = self.take()
            if self.accept("("):
                value = (lambda a, name, args: lambda env: self.method(a(env), name, [arg(env) for arg in args]))(value, name, self.items(")"))
            else:
                value = (lambda a, name: lambda env: a(env)[name])(value, name)
        return value

    def items(self, close):
        found = []
        while not self.accept(close):
            found.append(self.expression())
            if self.tokens[self.at] != close:
                self.take(",")
        return found

    def primary(self):
        token = self.take()
        if token == "(":
            value = self.expression()
            self.take(")")
            return value
        if token == "{":
            fields = {}
            while not self.accept("}"):
                name = self.take()
                self.take(":")
                fields[name] = self.expression()
                if self.tokens[self.at] != "}":
                    self.take(",")
            return lambda env: {name: value(env) for name, value in fields.items()}
        if token[0] in "\"'\x60":
            if "\\" in token or (token[0] == "\x60" and "$" in token):
                raise Unsupported(token)
            return lambda env: token[1:-1]
        if token in ("true", "false"):
            return lambda env: token == "true"
        if not re.fullmatch(r"[A-Za-z_]\w*", token):
            raise Unsupported(token)
        if self.accept("("):
            args = self.items(")")
            return lambda env: self.call(token, [arg(env) for arg in args])
        return lambda env: env[token]

    @staticmethod
    def method(value, name, args):
        if isinstance(value, str) and len(args) == 1:
            if name == "startsWith":
                return value.startswith(args[0])
            if name == "endsWith":
                return value.endswith(args[0])
            if name == "includes":
                return args[0] in value
            if name == "stripPrefix":
                return value[len(args[0]):] if value.startswith(args[0]) else value
        raise Unsupported(name)


def record_routes(code):
    """Expand record(rest, groups, actions) tables into collection, resource and action paths.

    The groups and actions of one table do not all combine, and an alias may serve only some
    groups, so paths that the function around the table does not serve are left out.
    Without a mount in that function the paths are relative.
    """
    rules = BlastoRules(code)
    words = r"\s*,\s*" + QUOTE + r"([\w -]+)" + QUOTE
    found = []
    for m in re.finditer(r"\brecord\(\s*(\w+)([^,;]*?)" + words + words + r"\s*,?\s*\)", code):
        rest, inner, groups, actions = m.groups()
        inner = "".join(re.findall(STRIP, inner))
        mounts = rules.mounts(rest, m.start())
        for group in groups.split():
            tails = [group, group + "/{}"] + [group + "/{}/" + action for action in actions.split() if action != "none"]
            full = [mount + inner + tail for mount in mounts or [""] for tail in tails]
            found += rules.served(m.start(), full) if mounts else full
    return found


def bridge_mounts(texts):
    """List (source, prefixes) for each bridge file that cuts a prefix off a path, such as
    url.pathname.slice("/api/admin/trust/".length) before it calls trust.route."""
    cut = r"\.(?:slice|replace)\(\s*" + QUOTE + "(/[^\"'\x60\\s]*/)" + QUOTE
    return [(text, prefixes) for text in texts if (prefixes := sorted(set(re.findall(cut, text))))]


def blasto_routes(text, bridge=()):
    """Yield (method, path) for every route in a .blasto source.

    A path that ends with * is a prefix. A path that is compared after its prefix was removed is
    joined to every prefix it is mounted under. The function itself removes the prefix, or the
    bridge file that calls it does. The path keeps no leading slash when neither shows the prefix.
    """
    code = source = blasto_code(text)
    rules = BlastoRules(source)
    found = []
    path = r"(/[^\"'\x60\s]*)"
    name = r"(?:\w+\.)*(?:pathname|path)\b"

    # A table such as "GET approvals" is reached through a command: if (op === "trust.route") { ... }
    def table(method, p, position):
        span = rules.enclosing(position)
        calls = re.finditer(r"\bop\s*===?\s*" + QUOTE + r"([\w.]+)" + QUOTE + r"\s*\)\s*\{([^{}]*)\}", source) if span else []
        ops = [m.group(1) for m in calls if re.search(r"\b" + span[0] + r"\(", m.group(2))]
        mounts = {p for text, prefixes in bridge for p in prefixes if any(re.search(QUOTE + re.escape(op) + QUOTE, text) for op in ops)}
        found.extend((method, mount + p) for mount in sorted(mounts) or [""])

    # Prefix guards are not routes themselves. Take them out before reading whole literals.
    # The blanks keep the length of the code, so positions still match the source.
    def prefix(m):
        method, p = m.group(1) or "", m.group(2)
        if p.startswith("/"):
            if p != "/":
                found.append((method, p + "*"))
        elif method:
            table(method, p + "*", m.start())
        return " " * len(m.group(0))

    code = re.sub(r"\b(?:startsWith|stripPrefix)\(\s*" + QUOTE + "(?:(" + METHODS + r") )?([^\"'\x60\s]+)" + QUOTE, prefix, code)
    for m in re.finditer(QUOTE + "(" + METHODS + r") (/?[^\"'\x60\s]+|/)" + QUOTE, code):
        if m.group(2).startswith("/"):
            found.append((m.group(1), m.group(2)))
        else:
            table(m.group(1), m.group(2), m.start())
    for m in re.finditer(r"@(" + METHODS + r")\(\s*" + QUOTE + path + QUOTE, code, re.I):
        found.append((m.group(1).upper(), m.group(2)))
    # An API path counts wherever it appears, so a new way to compare or match paths is not skipped.
    for m in re.finditer(QUOTE + r"(/(?:api|v1)/[^\"'\x60\s]*)" + QUOTE, code):
        found.append(("", m.group(1)))
    # Other paths need a path comparison or a match arm. A lone "/" there checks for an empty path.
    for pattern in [name + r"\s*===?\s*" + QUOTE + path + QUOTE, QUOTE + path + QUOTE + r"\s*===?\s*" + name,
                    QUOTE + path + QUOTE + r"(?=\s*(?:\|[^=;{}]*)?=>)"]:
        found += [("", m.group(1)) for m in re.finditer(pattern, code) if m.group(1) != "/"]
    # rest is what remains of a path after its prefix.
    for m in re.finditer(r"\brest\s*===?\s*" + QUOTE + r"([a-z][\w:/{}.-]*)" + QUOTE, code):
        paths = [mount + m.group(1) for mount in rules.mounts("rest", m.start())]
        found += [("", p) for p in rules.served(m.start(), paths) or [m.group(1)]]
    found += [("", p) for p in record_routes(source)]
    return found


def listed(route, paths):
    """Whether the spec covers a full path, or a prefix that ends with *."""
    p = route.rpartition(" ")[2]
    return any(q.startswith(p[:-1]) for q in paths) if p.endswith("*") else p in paths


def blasto_tables(files, bridge):
    """Yield (method, path, file) for the routes in the .blasto sources in files, a map of name to text.

    A path whose mount is not shown uses the only prefix guard in its file, or else the only one in
    the repository. With several to choose from it stays relative, and no spec entry matches it.
    """
    tables = {name: blasto_routes(text, bridge) for name, text in files.items()}
    guards = {name: {p[:-1] for _, p in table if p.startswith("/") and p.endswith("/*")} for name, table in tables.items()}
    everywhere = set().union(*guards.values())
    for name, table in tables.items():
        mounts = guards[name] or everywhere
        for method, p in table:
            yield method, next(iter(mounts)) + p if not p.startswith("/") and len(mounts) == 1 else p, name


def code_routes(root):
    routes = {}
    sources = {file: read(file) or "" for file in walk(root)}
    blasto = {str(file.relative_to(root)): text for file, text in sources.items() if file.suffix == ".blasto"}
    bridge = bridge_mounts(text for file, text in sources.items() if file.suffix != ".blasto")
    for method, p, rel in blasto_tables(blasto, bridge):
        routes.setdefault((method + " " if method else "") + (p if p.endswith("*") else norm(p)), rel)
    for file, text in sources.items():
        if file.suffix == ".blasto":
            continue
        rel = str(file.relative_to(root))
        dart = file.suffix == ".dart"

        def add(method, p):
            full = p
            if dart and not re.match(r"^/(api|v1)/", full):
                full = "/api" + full
            if not re.match(r"^/(api|v1)/", full):
                return
            key = (method + " " if method else "") + norm(full)
            routes.setdefault(key, rel)

        for m in re.finditer(QUOTE + "(" + METHODS + r") (/(?:api|v1)/[^\"'\x60\s]*)", text):
            add(m.group(1), m.group(2))
        for m in re.finditer(r"(?:pathname|path|url\.pathname)\s*===?\s*[\"'](/(?:api|v1)/[^\"']*)[\"']", text):
            add("", m.group(1))
        if dart:
            pattern = r"(?:request|_call|_list)\(\s*(['\"])(/[A-Za-z](?:[^'\"$]|" + INTERP + r")*)\1([^)]*)"
            for m in re.finditer(pattern, text):
                explicit = re.search(r"method:\s*'([A-Z]+)'", m.group(3))
                add(explicit.group(1) if explicit else ("POST" if re.search(r"\bdata:", m.group(3)) else "GET"), m.group(2))
    return routes

def cli_commands(root):
    commands = set()
    for file in walk(root):
        if file.suffix not in {".rs", ".blasto"}:
            continue
        for m in re.finditer(r"^ {2}blasto ([a-z][a-z-]*(?: [a-z][a-z-]*)?)", read(file) or "", re.M):
            if all(len(w) >= 2 for w in m.group(1).split(" ")):
                commands.add("blasto " + m.group(1))
    return commands


def screens(root):
    found = {}
    lib = root / "lib"
    if lib.is_dir():
        for f in sorted(lib.iterdir()):
            if re.search(r"(screen|page|view)s?\.dart$", f.name):
                found["lib/" + f.name] = f.stem.replace("_", " ")
    for pub in ["public", "website/public", "web"]:
        base = root / pub
        if base.is_dir():
            for f in sorted(base.rglob("*.html")):
                found[str(f.relative_to(root))] = f.name
    return found


def consumed(files):
    out = []
    for f in files:
        try:
            data = json.loads(read(f) or "")
        except ValueError:
            continue
        if not isinstance(data, dict):
            continue
        for c in data.get("consumes") or []:
            if not isinstance(c, dict):
                continue
            for e in (c.get("required_endpoints") or []) + (c.get("optional_endpoints") or []):
                if isinstance(e, dict) and e.get("path"):
                    out.append((c.get("service"), e.get("method", ""), e["path"]))
    return out


def find_repo(repos_dir, name):
    if not repos_dir or not name:
        return None
    for candidate in [name, "blasto-" + name, re.sub(r"^blasto-", "", name)]:
        d = Path(repos_dir) / candidate
        if (d / "spec").is_dir():
            return d
    return None


def run(root, repos_dir):
    level, problems = settings(root)
    findings = {k: [] for k in CHECKS}
    notes = list(problems)
    specs = spec_files(root)
    text = "\n".join(read(f) or "" for f in specs)

    if level["require_spec"] != "off":
        if not specs:
            findings["require_spec"].append("No BlastoSpec file found under spec/ (.blastospec or .json).")
        for doc in ["CLAUDE.md", "AGENTS.md"]:
            doc_text = read(root / doc)
            if doc_text is None:
                findings["require_spec"].append(f"{doc} is missing.")
                continue
            pointed = any(str(f.relative_to(root)) in doc_text or f.name in doc_text for f in specs)
            if not pointed and specs and re.search(r"spec/[^\s)\x60]*\.(blastospec|json)", doc_text):
                pointed = True
            if not pointed:
                findings["require_spec"].append(f"{doc} does not point at the repo's BlastoSpec.")

    if (level["coverage_check"] != "off" or level["scheduled_review"] != "off") and specs:
        gaps = []
        paths = spec_paths(text)
        routes = code_routes(root)
        for route, file in routes.items():
            if not listed(route, paths):
                known = route.rpartition(" ")[2].startswith("/")
                gaps.append(f"{route} ({file}) is not listed in the BlastoSpec." + ("" if known else " The prefix it is mounted under is unclear."))
        lower = text.lower()
        for cmd in sorted(cli_commands(root)):
            if cmd not in lower:
                gaps.append(f"CLI command '{cmd}' is not listed in the BlastoSpec.")
        for file, label in screens(root).items():
            if Path(file).name not in text and label.lower() not in lower:
                gaps.append(f"Screen {file} is not listed in the BlastoSpec.")
        if level["coverage_check"] != "off":
            findings["coverage_check"] += gaps
        if level["scheduled_review"] != "off":
            findings["scheduled_review"] += ["Drift: " + g for g in gaps]

    if level["cross_repo"] != "off":
        calls = consumed(specs)
        if not repos_dir:
            if calls:
                notes.append("cross_repo skipped: pass --repos DIR (or BLASTOSPEC_REPOS_DIR) with sibling checkouts.")
        else:
            missing = set()
            for service, method, p in calls:
                other = find_repo(repos_dir, service)
                if not other:
                    missing.add(str(service))
                    continue
                other_text = "\n".join(read(f) or "" for f in spec_files(other))
                if norm(p) not in spec_paths(other_text):
                    findings["cross_repo"].append(f"{method} {p} is called from this repo but {other.name} does not list it.")
            for service in sorted(missing):
                notes.append(f"cross_repo: no checkout found for service {service}.")

    if level["pr_reminder"] != "off":
        templates = [".github/pull_request_template.md", ".github/PULL_REQUEST_TEMPLATE.md", "docs/pull_request_template.md", "pull_request_template.md"]
        hit = next((t for t in (read(root / t) for t in templates) if t is not None), None)
        if hit is None:
            findings["pr_reminder"].append("No pull request template asks whether the BlastoSpec was updated.")
        elif not re.search("blastospec", hit, re.I):
            findings["pr_reminder"].append("The pull request template does not ask whether the BlastoSpec was updated.")
    return level, findings, notes


def main():
    root = Path(arg("--root", ".")).resolve()
    repos_dir = arg("--repos", os.environ.get("BLASTOSPEC_REPOS_DIR", ""))
    level, findings, notes = run(root, repos_dir)
    lines, fail = [], False
    for key in CHECKS:
        items, lvl = findings[key], level[key]
        if lvl == "off":
            lines.append(f"{key}: off")
        elif not items:
            lines.append(f"{key}: ok ({lvl})")
        else:
            fail = fail or lvl == "required"
            lines.append(f"{key}: {len(items)} {'failure(s)' if lvl == 'required' else 'warning(s)'}")
            lines += [f"  {'error' if lvl == 'required' else 'warning'}: {i}" for i in items]
    lines += [f"note: {n}" for n in notes]
    output = "\n".join(lines)
    print(json.dumps({"level": level, "findings": findings, "notes": notes, "fail": fail}, indent=2) if "--json" in sys.argv else output)
    report = arg("--report")
    if report:
        Path(report).write_text("# BlastoSpec drift report\n\n\x60\x60\x60\n" + output + "\n\x60\x60\x60\n", encoding="utf-8")
    if os.environ.get("GITHUB_ACTIONS"):
        for key in CHECKS:
            for item in findings[key]:
                print(f"::{'error' if level[key] == 'required' else 'warning'} title=BlastoSpec {key}::{item}")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
