import { MAX_ERROR_REPORTS, errorReporter, reportedError } from "./error-reports";

describe("error reports", () => {
  it("an error is its name, its message and the top of its stack, without the page's address", () => {
    const error = new TypeError("x is undefined");
    error.stack = [
      "TypeError: x is undefined",
      ...Array.from(
        { length: 9 },
        (_, i) => `    at f${i} (http://tauri.localhost/assets/a.js:${i}:2)`,
      ),
    ].join("\n");
    expect(reportedError(error, "http://tauri.localhost")).toBe(
      "TypeError: x is undefined | at f0 (assets/a.js:0:2) | at f1 (assets/a.js:1:2) | at f2 (assets/a.js:2:2) | at f3 (assets/a.js:3:2) | at f4 (assets/a.js:4:2) | at f5 (assets/a.js:5:2)",
    );
    error.stack = "f@tauri://localhost/assets/a.js:1:2\nglobal code@a.js:3:4";
    expect(reportedError(error, "tauri://localhost")).toBe(
      "TypeError: x is undefined | f@assets/a.js:1:2 | global code@a.js:3:4",
    );
    delete error.stack;
    expect(reportedError(error)).toBe("TypeError: x is undefined");
  });

  it("what a command refused with leaves only its code: the rest may be the user's", () => {
    expect(reportedError("not_configured")).toBe("a refused command: not_configured");
    expect(reportedError("import: 会议录音.m4a cannot be read")).toBe("a refused command: import");
    expect(reportedError("规则「张三」已存在")).toBe("a refused command: 9 characters");
    expect(reportedError({ secret: 1 })).toBe("a thrown object");
    expect(reportedError(null)).toBe("a thrown null");
  });

  it("reports an error once, and stops after a while", () => {
    const reported: string[] = [];
    const report = errorReporter((message) => reported.push(message));
    report("/home", "first");
    report("/home", "first");
    expect(reported).toEqual(["/home: a refused command: first"]);
    for (let i = 0; i < 40; i += 1) report("/home", `code_${i}`);
    expect(reported).toHaveLength(MAX_ERROR_REPORTS);
  });
});
