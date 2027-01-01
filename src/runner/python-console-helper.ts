// The Python side of the console (python-console.ts), loaded into a console worker's interpreter
// after RUNNER_PY (whose helpers it uses) and before the lockdown. It is Pyodide's own
// pyodide.console.Console (Pyodide 314.0.7: push() returns a ConsoleFuture whose syntax_check is
// "incomplete", "syntax-error" or "complete"; a complete input runs through runcode() on the event
// loop), with runcode() replaced so that:
//   - the value of an expression goes through sys.displayhook, as in Python's REPL (its repr is
//     printed and kept in _);
//   - nothing escapes into the event loop: KeyboardInterrupt (Stop and the limits), SystemExit and
//     MemoryError are caught and reported, so the session survives an interrupt; an interrupt is
//     only raised in the input's own code, never in the event loop's callbacks (_cc_sigint);
//   - tracebacks are trimmed of every frame before the typed input's (or the file's) first one,
//     the way a normal run's are, with workspace files by their relative names;
//   - an input that imports a package this interpreter hasn't loaded doesn't run (need-packages):
//     packages can only load before the lockdown, in a new worker.
// Each input is its own "<python-input-N>" with its lines in linecache, as in CPython 3.13+.
// Several lines typed at once that aren't one statement run as one block (Python 3.13's REPL runs
// a pasted block too); the last one's value is shown.
//
// __cc_push(source) and __cc_run_file(entry, cwd) return a JSON string at once (incomplete input,
// a syntax error) or a future that resolves to one: {"status", "recycle", "imports"}.
//
// String.raw keeps Python's backslashes as written; the code must not contain "${" or backticks.

export const CONSOLE_PY = String.raw`
import ast, asyncio, builtins, importlib.util, json, linecache, os, signal, sys, traceback
from pyodide.code import find_imports
from pyodide.console import Console
from _pyodide._base import CodeRunner

_CC = {}
_INPUT = "<python-input-"


def _cc_ours(name):
    """A frame of the person's code: a typed input, or a workspace file."""
    return isinstance(name, str) and (name.startswith(_INPUT) or _in_ws(name))


def _cc_first(tb):
    """Drops our frames, asyncio's and Pyodide's: everything before the first frame of the person's code."""
    while tb is not None and not _cc_ours(tb.tb_frame.f_code.co_filename):
        tb = tb.tb_next
    return tb


def _cc_notes(e, seen=None):
    """Pyodide's advice to install with micropip doesn't apply here: it is removed (as runs do)."""
    seen = seen if seen is not None else set()
    if e is None or id(e) in seen:
        return
    seen.add(id(e))
    if isinstance(e, ModuleNotFoundError):
        e.__notes__ = [n for n in (getattr(e, "__notes__", None) or []) if "micropip" not in n and "loadPackage" not in n]
        e._PYODIDE_ADDED_NOTE = True
    _cc_notes(e.__cause__, seen)
    _cc_notes(e.__context__, seen)


def _cc_last(tb):
    """Drops the interrupt handler's own frame (_cc_sigint raises KeyboardInterrupt), the last one."""
    t = tb
    while t is not None and t.tb_next is not None:
        if t.tb_next.tb_frame.f_code is _cc_sigint.__code__:
            t.tb_next = None
        t = t.tb_next
    return tb


def _cc_report(e):
    """Prints a CPython-style traceback of e without our frames."""
    _cc_notes(e)
    te = traceback.TracebackException(type(e), e, _cc_last(_cc_first(e.__traceback__)), compact=True)
    _relabel(te)
    sys.stderr.write("".join(te.format(colorize=False)))


def _cc_flush():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.flush()
        except Exception:
            pass


def _cc_needs(names):
    """Import names of packages this build has (numpy, pandas...) that aren't loaded here."""
    out = []
    for name in names:
        if name in _config["imports"] and name not in sys.modules:
            try:
                if importlib.util.find_spec(name) is None:
                    out.append(name)
            except Exception:
                out.append(name)
    return sorted(set(out))


def _cc_sigint(signum, frame):
    """SIGINT (Stop, Ctrl+C, a limit) raises KeyboardInterrupt only in the input's own code.

    Python's own handler raises it in whatever is running, and that is often not the input: the
    event loop's callbacks run before an input's code starts, after it ends, and whenever it
    waits (time.sleep, which Pyodide turns into a wait on the event loop where it can). Nothing
    catches it there, so the input never answered and the session was killed for not responding.
    The input's code is whatever _cc_guarded is running. Anywhere else the interrupt is put back
    in the flag Python polls (__cc_configure's again), to be seen again a moment later, until
    that code is running. (An input waiting for a task of its own that never ends, as in
    asyncio.run(forever()), is never running again: it is stopped with its session, as before.)"""
    f = frame if _CC["live"] else None
    while f is not None:
        if f.f_code is _cc_guarded.__code__:
            raise KeyboardInterrupt
        f = f.f_back
    _CC["again"](signum)


def _cc_prepare():
    """Before each input: a fresh stdin, and Stop works again (a program may have replaced SIGINT's handler)."""
    _CC["live"] = False
    signal.signal(signal.SIGINT, _cc_sigint)
    old = sys.stdin
    sys.stdin = sys.__stdin__ = _fresh_stdin()
    try:
        old.close()
    except Exception:
        pass


def _cc_result(status):
    recycle = sys.__stdout__ is None or sys.__stdout__.closed or sys.__stderr__ is None or sys.__stderr__.closed
    return json.dumps({"status": status, "recycle": bool(recycle)})


async def _cc_guarded(imports, run):
    """Runs one input (run: a coroutine function) unless it needs a package; returns its JSON result."""
    try:
        need = _cc_needs(imports())
    except Exception:
        need = []
    if need:
        return json.dumps({"status": "need-packages", "imports": need, "recycle": False})
    status = "ok"
    try:
        try:
            try:
                # From here to the finally below, Stop and the limits raise KeyboardInterrupt (_cc_sigint).
                _CC["live"] = True
                await run()
            finally:
                _cc_flush()
        except SystemExit:
            status = "exit"
        except BaseException as e:
            status = "interrupted" if isinstance(e, KeyboardInterrupt) else "oom" if isinstance(e, MemoryError) else "error"
            try:
                _cc_report(e)
                _cc_flush()
            except KeyboardInterrupt:  # Stop pressed while the error was being printed
                status = "interrupted"
            except MemoryError:
                status = "oom"
    except KeyboardInterrupt:  # Stop landing between the steps above
        status = "interrupted"
    finally:
        # A Stop or time limit landing from now on has nothing left to stop: it is ignored, through
        # the clean-up and the event loop's steps that deliver the answer (the page clears the flag
        # when the answer arrives).
        _CC["live"] = False
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        # Tasks the input left running would go on outside any time limit: they end with it.
        this = asyncio.current_task()
        for task in asyncio.all_tasks():
            if task is not this:
                task.cancel()
    return _cc_result(status)


class _ExecFlowConsole(Console):
    async def runcode(self, source, code):
        async def run():
            value = await code.run_async(self.globals)
            if value is not None:
                sys.displayhook(value)
        return await _cc_guarded(lambda: find_imports(source), run)


def __cc_configure(again):
    """again(signum) puts an interrupt back in the flag Python polls (see _cc_sigint)."""
    os.makedirs(ROOT, exist_ok=True)
    os.chdir(ROOT)
    sys.path[:] = [ROOT] + [p for p in sys.path if p not in ("", ".")]
    sys.dont_write_bytecode = True
    names = {"__name__": "__main__", "__doc__": None, "__builtins__": builtins}
    _CC.update(console=_ExecFlowConsole(names, filename=_INPUT + "0>", dont_inherit=True), n=0, live=False, again=again)


def _cc_lines(name, source):
    lines = [line + "\n" for line in source.split("\n")]
    linecache.cache[name] = (len(source), None, lines, name)


def __cc_push(source):
    c = _CC["console"]
    name = _INPUT + str(_CC["n"]) + ">"
    c.buffer = []
    c.filename = name
    _cc_prepare()
    future = c.push(source)
    if future.syntax_check == "incomplete":
        return json.dumps({"status": "more", "recycle": False})
    _CC["n"] += 1
    _cc_lines(name, source)
    if future.syntax_check == "complete":
        return future
    e = future.exception()
    if isinstance(e, SyntaxError) and "\n" in source.strip():
        # Several lines at once (pasted, or Shift+Enter): one statement at a time is the classic
        # REPL's rule, but they are run as one block, as Python 3.13's REPL runs a pasted block,
        # showing the last one's value; a block that doesn't compile is reported as a file's would be.
        try:
            code = CodeRunner(source, filename=name, flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT, dont_inherit=True).compile()
        except (OverflowError, SyntaxError, ValueError) as e2:
            _cc_report(e2)
            return _cc_result("error")

        async def run():
            value = await code.run_async(c.globals)
            if value is not None:
                sys.displayhook(value)
        return asyncio.ensure_future(_cc_guarded(lambda: find_imports(source), run))
    _cc_report(e)
    return _cc_result("error")


def __cc_run_file(entry, cwd):
    """Runs a workspace file in the session's names (like IPython's %run): __name__ is "__main__",
    sys.argv is [file], its folder is the working directory and comes first on sys.path. Edited
    workspace modules are imported afresh."""
    c = _CC["console"]
    path = os.path.join(ROOT, *entry.split("/"))
    _cc_prepare()
    for key in [k for k in linecache.cache if _in_ws(k)]:
        del linecache.cache[key]
    _forget_workspace_modules()
    sys.path[:] = [os.path.dirname(path)] + [p for p in sys.path if p not in ("", ".") and not _in_ws(p)]
    sys.argv[:] = [path]
    os.chdir(os.path.join(ROOT, *cwd.split("/")) if cwd else ROOT)

    async def run():
        with open(path, "rb") as f:
            source = f.read()
        code = compile(source, path, "exec", dont_inherit=True)
        c.globals["__file__"] = path
        c.globals["__name__"] = "__main__"
        exec(code, c.globals)

    return asyncio.ensure_future(_cc_guarded(lambda: _program_imports(path)[0], run))
`;
