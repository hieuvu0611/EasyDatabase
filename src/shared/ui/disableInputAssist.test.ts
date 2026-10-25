import { describe, it, expect, afterEach } from "vitest";
import { disableInputAssist, NO_ASSIST_ATTRS } from "./disableInputAssist";

const expectNoAssist = (el: Element) => {
  for (const [name, value] of Object.entries(NO_ASSIST_ATTRS)) expect(el.getAttribute(name)).toBe(value);
};

describe("disableInputAssist", () => {
  let stop: () => void = () => {};
  afterEach(() => {
    stop();
    document.body.innerHTML = "";
  });

  it("covers fields already on the page", () => {
    document.body.innerHTML = `<input id="a" /><textarea id="b"></textarea>`;
    stop = disableInputAssist();
    expectNoAssist(document.getElementById("a")!);
    expectNoAssist(document.getElementById("b")!);
  });

  it("covers fields rendered later, including nested ones", async () => {
    stop = disableInputAssist();
    const wrap = document.createElement("div");
    wrap.innerHTML = `<form><input id="late" type="text" /></form>`;
    document.body.appendChild(wrap);
    await Promise.resolve();
    expectNoAssist(document.getElementById("late")!);
  });

  it("overrides fields that explicitly enabled assistance", () => {
    document.body.innerHTML = `<input id="a" autocomplete="on" spellcheck="true" />`;
    stop = disableInputAssist();
    expectNoAssist(document.getElementById("a")!);
  });
});
