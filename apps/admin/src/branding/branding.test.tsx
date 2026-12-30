import { ThemeProvider } from "@mui/material/styles";
import {
  BRAND_SEED,
  BrandLogo,
  BrandingPreview,
  DEFAULT_BRANDING,
  Mark,
  NameMark,
  createAppTheme,
  getBranding,
  m3Colors,
  parseBranding,
  setBranding,
  type Branding,
} from "@rustpost/ui";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { prepareImage } from "./image.ts";
import { problem, renderApp } from "../test/renderApp.tsx";

vi.mock("./image.ts", async (original) => ({
  ...(await original<typeof import("./image.ts")>()),
  // jsdom draws nothing: the frame of a 30 x 10 PNG.
  prepareImage: vi.fn(async () => {
    const bytes = "\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x1e\0\0\0\x0a\x08\x06\0\0\0\0\0\0\0\0\0\0\0IEND\xae\x42\x60\x82";
    return { url: `data:image/png;base64,${btoa(bytes)}`, width: 30, height: 10 };
  }),
}));

const ADMIN = "admin@rustpost.test";
const IMAGE = { url: "/api/branding/logo/abc", width: 300, height: 80 };

/** Once, and next to what Emotion keeps in the head: the page's own title is recorded when it is first read. */
beforeAll(() => {
  document.title = "RustPost Admin";
  document.head.insertAdjacentHTML(
    "beforeend",
    '<link rel="icon" href="/favicon.ico"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="#000000">',
  );
});
afterEach(() => {
  act(() => setBranding(DEFAULT_BRANDING));
  vi.unstubAllGlobals();
});

async function open(intercept?: (url: string, init: RequestInit) => Response | null) {
  const view = renderApp({ signedInAs: ADMIN, path: "/branding", intercept });
  const name = await screen.findByLabelText("Product name");
  return { ...view, name };
}
/** Whether the browser would ask before it leaves the page. */
const leaving = () => {
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  return unload.defaultPrevented;
};
const save = () => screen.getByRole("button", { name: "Save" });

describe("the branding page", () => {
  it("is for server admins only", async () => {
    const { requests } = renderApp({ signedInAs: "lucia@example.org", path: "/branding" });
    expect(await screen.findByText("Page not found")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    expect(within(nav).queryByRole("link", { name: "Branding" })).not.toBeInTheDocument();
    expect(requests().some((request) => request.includes("branding"))).toBe(false);
  });

  it("saves a name, a colour and a logo, and only then changes the console", async () => {
    const { user, name, server } = await open();
    // The top bar; the page has a header of its own.
    const banner = screen.getAllByRole("banner")[0]!;
    expect(save()).toBeDisabled();
    await user.type(name, "Acme Mail");
    await user.click(screen.getByRole("button", { name: "Blue" }));
    await user.upload(screen.getByLabelText("Logo: file"), new File(["x"], "logo.png", { type: "image/png" }));
    await waitFor(() => expect(save()).toBeEnabled());
    expect(document.title).toBe("RustPost Admin");
    expect(within(banner).queryByRole("img", { name: "Acme Mail" })).toBeNull();

    await user.click(save());
    expect(await screen.findByRole("status")).toHaveTextContent("Saved.");
    expect(server.branding.stored).toMatchObject({ name: "Acme Mail", primaryColor: "#1a6bb8", logo: { width: 30, height: 10 }, revision: 1 });
    expect(within(banner).getByRole("img", { name: "Acme Mail" })).toHaveAttribute("src", server.branding.stored.logo!.url);
    expect(document.title).toBe("Acme Mail Admin");
    expect(save()).toBeDisabled();
  });

  it("keeps the draft when someone else saved, and loads theirs on request", async () => {
    const { user, name, server } = await open();
    server.branding.changeAs({ name: "Theirs" });
    await user.type(name, "Mine");
    await user.click(save());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Someone else changed the branding");
    expect(name).toHaveValue("Mine");
    expect(save()).toBeDisabled();
    await user.click(within(alert).getByRole("button", { name: "Load the current branding" }));
    await waitFor(() => expect(screen.getByLabelText("Product name")).toHaveValue("Theirs"));
  });

  it("says that a save without an answer may have landed", async () => {
    const { user, name } = await open((url, init) => (url.endsWith("/branding") && init.method === "PUT" ? problem(502, "bad_gateway") : null));
    await user.type(name, "Mine");
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent("may or may not be saved");
    expect(save()).toBeDisabled();
  });

  it("keeps the draft while another page is open", async () => {
    const { user, name } = await open();
    await user.type(name, "Mine");
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    await user.click(within(nav).getByRole("link", { name: "Domains" }));
    expect(screen.queryByLabelText("Product name")).toBeNull();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    await user.click(within(nav).getByRole("link", { name: "Branding" }));
    expect(await screen.findByLabelText("Product name")).toHaveValue("Mine");
  });

  it("asks before signing out with unsaved changes", async () => {
    const { user, name } = await open();
    const signOut = async () => {
      await user.click(screen.getByRole("button", { name: /^Account:/ }));
      await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    };
    await user.type(name, "Mine");
    await signOut();
    const dialog = await screen.findByRole("dialog", { name: "Sign out and lose your unsaved changes?" });
    expect(dialog).toHaveTextContent("What you changed in Branding is not saved yet.");
    expect(dialog).not.toHaveTextContent("Antispam");
    await user.click(within(dialog).getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByLabelText("Product name")).toHaveValue("Mine");

    await user.clear(screen.getByLabelText("Product name"));
    await signOut();
    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
  });

  it("asks before signing out while a picture is being read", async () => {
    vi.mocked(prepareImage).mockReturnValueOnce(new Promise(() => {}));
    const { user } = await open();
    await user.upload(screen.getByLabelText("Logo: file"), new File(["x"], "logo.png", { type: "image/png" }));
    await user.click(screen.getByRole("button", { name: /^Account:/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("What you changed in Branding is not saved yet.");
    expect(leaving()).toBe(true);
  });

  it("lets the browser leave once nothing is unsaved", async () => {
    const { user, name } = await open();
    expect(leaving()).toBe(false);
    await user.type(name, "Mine");
    expect(leaving()).toBe(true);
    await user.click(save());
    await screen.findByRole("status");
    expect(leaving()).toBe(false);
  });

  it("keeps the newer look when a save is answered after sign-out", async () => {
    let answer: (response: Response) => void = () => {};
    const { user, name, server, unmount } = await open((url, init) =>
      url.endsWith("/branding") && init.method === "PUT" ? (new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response) : null,
    );
    await user.type(name, "Old");
    await user.click(save());
    unmount();
    act(() => setBranding({ ...DEFAULT_BRANDING, name: "New" }));
    await act(async () => {
      answer(Response.json({ ...server.branding.stored, name: "Old", revision: 1 }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(getBranding().name).toBe("New");
  });

  it("keeps the accent field while its text is replaced", async () => {
    const { user, server } = await open();
    await user.click(screen.getByLabelText("Use another color for selected items"));
    const accent = screen.getByLabelText("Accent color");
    await user.clear(accent);
    expect(accent).toBeInTheDocument();
    expect(save()).toBeDisabled();
    await user.type(accent, "#00796b");
    await user.click(save());
    await screen.findByRole("status");
    expect(server.branding.stored.accentColor).toBe("#00796b");
  });

  it("says why the server refused an image", async () => {
    const { user, name } = await open((url, init) =>
      url.endsWith("/branding") && init.method === "PUT" ? problem(422, "request.invalid", { errors: [{ field: "logo", code: "image.too_large" }] }) : null,
    );
    await user.type(name, "Mine");
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent("One of the images is too large.");
    expect(save()).toBeEnabled();
  });

  it("says that an older server can't do it", async () => {
    renderApp({ signedInAs: ADMIN, path: "/branding", intercept: (url) => (url.endsWith("/branding") ? problem(404, "not_found") : null) });
    expect(await screen.findByRole("alert")).toHaveTextContent("Update the server first");
  });

  it("names an unfinished colour and offers to load again after a failure", async () => {
    let broken = true;
    const view = renderApp({ signedInAs: ADMIN, path: "/branding", intercept: (url) => (broken && url.endsWith("/branding") ? problem(500, "server.error") : null) });
    const alert = await screen.findByRole("alert");
    broken = false;
    await view.user.click(within(alert).getByRole("button", { name: "Try again" }));
    await view.user.type(await screen.findByLabelText("Main color"), "#12");
    expect(screen.getByText("Enter a color such as #1a6bb8.")).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });
});

describe("the look of the page", () => {
  it("takes only what is valid of the server's document", () => {
    expect(parseBranding({ name: " Acme ", primaryColor: "#1A6BB8", accentColor: "red", logo: IMAGE, icon: { ...IMAGE, url: "https://elsewhere.example/x.png" }, logoDark: { ...IMAGE, width: 0 } })).toEqual({
      ...DEFAULT_BRANDING,
      name: "Acme",
      primaryColor: "#1a6bb8",
      logo: IMAGE,
    });
    for (const value of [null, "x", 3, []]) expect(parseBranding(value)).toEqual(DEFAULT_BRANDING);
  });

  it("changes the title, the icon and the browser's colour, and puts them back", () => {
    const icon = { url: "/api/branding/icon/x", width: 64, height: 64 };
    act(() => setBranding({ ...DEFAULT_BRANDING, name: "$& Acme", primaryColor: "#1a6bb8", icon }));
    expect(getBranding().name).toBe("$& Acme");
    expect(document.title).toBe("$& Acme Admin");
    expect(document.querySelector('link[rel="icon"]')).toHaveAttribute("href", icon.url);
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute("content", m3Colors("#1a6bb8", true).surfaceContainer);
    act(() => setBranding(DEFAULT_BRANDING));
    expect(document.title).toBe("RustPost Admin");
    expect(document.querySelector('link[rel="icon"]')).toHaveAttribute("href", "/favicon.ico");
  });

  it("reads the branding the server wrote into the page", async () => {
    document.head.insertAdjacentHTML("beforeend", `<meta name="rustpost-branding" content='${JSON.stringify({ name: "Acme", logo: IMAGE })}'>`);
    vi.resetModules();
    const fresh = await import("@rustpost/ui/brand");
    expect(fresh.getBranding()).toEqual({ ...DEFAULT_BRANDING, name: "Acme", logo: IMAGE });
    expect(document.title).toBe("Acme Admin");
    document.querySelector('meta[name="rustpost-branding"]')!.remove();
  });

  it("goes back to the page's own icon after it loaded with another", async () => {
    document.head.insertAdjacentHTML("beforeend", `<meta name="rustpost-branding" content='${JSON.stringify({ icon: IMAGE })}'>`);
    vi.resetModules();
    const fresh = await import("@rustpost/ui/brand");
    const link = document.querySelector('link[rel="icon"]');
    fresh.getBranding();
    expect(link).toHaveAttribute("href", IMAGE.url);
    fresh.setBranding(DEFAULT_BRANDING);
    expect(link).toHaveAttribute("href", "/favicon.ico");
    document.querySelector('meta[name="rustpost-branding"]')!.remove();
  });

  it("never shrinks a logo to nothing", () => {
    for (const [width, height] of [[900, 1], [1, 900]] as const) {
      const { container, unmount } = render(
        <ThemeProvider theme={createAppTheme({ seed: BRAND_SEED, dark: false, density: "comfortable", direction: "ltr" })}>
          <BrandingPreview value={{ ...DEFAULT_BRANDING, logo: { ...IMAGE, width, height } }}>
            <NameMark />
          </BrandingPreview>
        </ThemeProvider>,
      );
      const image = container.querySelector("img")!;
      expect(Number(image.getAttribute("width"))).toBeGreaterThanOrEqual(1);
      expect(Number(image.getAttribute("height"))).toBeGreaterThanOrEqual(1);
      unmount();
    }
  });

  it("shows the server's logo on the sign-in page, on a plate in the dark theme", async () => {
    act(() => setBranding({ ...DEFAULT_BRANDING, name: "Acme", logo: IMAGE }));
    const { unmount } = renderApp();
    expect(await screen.findByRole("img", { name: "Acme" })).toHaveAttribute("src", IMAGE.url);
    unmount();
    localStorage.setItem("rustpost.admin.settings", JSON.stringify({ theme: "dark" }));
    renderApp();
    expect(await screen.findByRole("img", { name: "Acme" })).toHaveStyle({ backgroundColor: "rgb(255, 255, 255)" });
  });

  it("picks each image by theme and place", () => {
    const image = (slot: string) => ({ ...IMAGE, url: `/api/branding/${slot}/x` });
    const shown = (branding: Partial<Branding>, dark: boolean, element: ReactNode) => {
      const { container, unmount } = render(
        <ThemeProvider theme={createAppTheme({ seed: BRAND_SEED, dark, density: "comfortable", direction: "ltr" })}>
          <BrandingPreview value={{ ...DEFAULT_BRANDING, ...branding }}>{element}</BrandingPreview>
        </ThemeProvider>,
      );
      const src = container.querySelector("img")?.getAttribute("src") ?? null;
      unmount();
      return src;
    };
    const [logo, logoDark, icon] = [image("logo"), image("logoDark"), image("icon")];
    for (const element of [<BrandLogo key="a" />, <NameMark key="b" />, <NameMark key="c" hideText />]) {
      expect(shown({ logo, logoDark }, false, element)).toBe(logo.url);
      expect(shown({ logo, logoDark }, true, element)).toBe(logoDark.url);
      expect(shown({ logoDark }, true, element)).toBe(logoDark.url);
      expect(shown({ logo }, true, element)).toBe(logo.url);
      expect(shown({ logoDark }, false, element)).not.toBe(logoDark.url);
      expect(shown({ icon }, false, element)).toBe(icon.url);
    }
    expect(shown({ logo, icon }, false, <NameMark hideText />)).toBe(icon.url);
    // The small ornament: the icon, RustPost's own, or nothing next to a foreign logo.
    expect(shown({ logo, icon }, false, <Mark />)).toBe(icon.url);
    expect(shown({ logo }, false, <Mark />)).toBeNull();
    expect(shown({}, false, <Mark />)).toMatch(/crab/);
  });

  it("keeps text readable (4.5:1) with any colours", () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((at) => {
        const v = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (a: string, b: string) => {
      const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    const colors = ["#000000", "#ffffff", "#ffff00", "#00ff00", "#0000ff", "#ff0000", "#808080", "#1a6bb8"];
    for (const seed of colors) {
      for (const accent of [null, ...colors]) {
        for (const dark of [false, true]) {
          const c = m3Colors(seed, dark, accent);
          for (const [on, under] of [
            [c.onPrimary, c.primary],
            [c.onSecondary, c.secondary],
            [c.onSecondaryContainer, c.secondaryContainer],
            [c.onSurface, c.surfaceContainer],
          ] as const) {
            expect(contrast(on, under), `${seed} ${accent} ${dark}`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });
});
