import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { ErDiagramWorkspace } from "./ErDiagramWorkspace";
import * as schemaApi from "../explorer/schemaApi";
import * as erApi from "./erApi";

vi.mock("../explorer/schemaApi", () => ({
  listDatabases: vi.fn(),
  switchMongoDb: vi.fn(),
  describeSchema: vi.fn(),
  listTables: vi.fn(),
  describeTable: vi.fn(),
  listIndexes: vi.fn(),
  listForeignKeys: vi.fn(),
  listAllForeignKeys: vi.fn(),
}));

vi.mock("./erApi", () => ({
  loadErLayout: vi.fn(),
  saveErLayout: vi.fn(),
  executeErSql: vi.fn(),
  aiArrangeErLayout: vi.fn(),
  openErPopoutWindow: vi.fn(),
  setNativeWindowFullscreen: vi.fn(),
}));

const openMenu = (name: RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

const pickMenuItem = (name: RegExp) =>
  fireEvent.click(screen.getByRole("menuitem", { name }));

const LAYOUT_BTN = /^Layout|^Bố cục/i;
const MORE_BTN = /More toolbar actions|Thêm thao tác/i;

describe("ErDiagramWorkspace UI & Features", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    if (typeof ResizeObserver === "undefined") {
      (globalThis as any).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }

    vi.mocked(schemaApi.listDatabases).mockResolvedValue(["public"]);
    vi.mocked(schemaApi.switchMongoDb).mockResolvedValue(undefined);
    vi.mocked(schemaApi.describeSchema).mockResolvedValue([
      {
        table_name: "users",
        columns: [
          { name: "id", data_type: "integer", nullable: false, is_pk: true },
          { name: "email", data_type: "varchar(255)", nullable: false, is_pk: false },
        ],
      },
      {
        table_name: "orders",
        columns: [
          { name: "id", data_type: "integer", nullable: false, is_pk: true },
          { name: "user_id", data_type: "integer", nullable: false, is_pk: false },
        ],
      },
    ]);
    vi.mocked(schemaApi.listAllForeignKeys).mockResolvedValue({
      orders: [
        {
          name: "fk_orders_user_id",
          columns: "user_id",
          referenced_table: "users",
          referenced_columns: "id",
          on_update: "CASCADE",
          on_delete: "CASCADE",
        },
      ],
    });
    vi.mocked(schemaApi.listIndexes).mockResolvedValue([]);
    vi.mocked(erApi.loadErLayout).mockResolvedValue(null);
    vi.mocked(erApi.saveErLayout).mockResolvedValue(undefined);
    vi.mocked(erApi.aiArrangeErLayout).mockResolvedValue(
      JSON.stringify({
        provider: "OpenAI · gpt-4o",
        thinking_steps: ["Grouped users and orders following custom prompt"],
        recommended_view_mode: "compact",
        domains: [
          {
            name: "Core Commerce",
            color: "#10b981",
            reason: "Customer order flow",
            tables: ["users", "orders"],
            table_tiers: { users: 0, orders: 1 },
          },
        ],
      })
    );
  });

  it("opens AI Prompt panel, submits a custom prompt to AI, and updates domains", async () => {
    render(<ErDiagramWorkspace connId="conn-1" dbType="postgres" database="public" />);

    await waitFor(() => {
      expect(screen.getByText("users")).toBeTruthy();
      expect(screen.getByText("orders")).toBeTruthy();
    });

    // Open the Layout menu and choose Prompt AI
    openMenu(LAYOUT_BTN);
    pickMenuItem(/Prompt AI/i);

    // Custom prompt textarea should now be visible
    const textarea = screen.getByPlaceholderText(/Group into 3 domains|Gom thành 3 phân hệ/i);
    fireEvent.change(textarea, {
      target: { value: "Group users and orders into Core Commerce in compact view" },
    });

    // Click Arrange with Prompt button
    const runBtn = screen.getByText(/Arrange with Prompt|Sắp xếp theo Prompt/i);
    fireEvent.click(runBtn);

    await waitFor(() => {
      expect(erApi.aiArrangeErLayout).toHaveBeenCalledWith(
        expect.any(String),
        "Group users and orders into Core Commerce in compact view"
      );
      expect(screen.getAllByText("Core Commerce").length).toBeGreaterThan(0);
    });
  });

  it("toggles Fullscreen diagram mode via button and F/Escape shortcuts and supports collapsing toolbar", async () => {
    const { container } = render(
      <ErDiagramWorkspace connId="conn-1" dbType="postgres" database="public" />
    );

    await waitFor(() => {
      expect(screen.getByText("users")).toBeTruthy();
    });

    const rootEl = container.firstElementChild as HTMLElement;
    expect(rootEl.className).not.toContain("fixed inset-0");

    // Press 'f' key to enter Fullscreen mode
    fireEvent.keyDown(window, { key: "f" });
    expect(rootEl.className).toContain("fixed inset-0");
    expect(rootEl.className).toContain("w-screen");
    expect(rootEl.className).toContain("h-screen");

    // Press 'Escape' to exit Fullscreen mode
    fireEvent.keyDown(window, { key: "Escape" });
    expect(rootEl.className).not.toContain("fixed inset-0");

    // Open Quick Table Navigator
    fireEvent.click(
      screen.getByRole("button", { name: /Table & Domain Navigator|Điều hướng nhanh Bảng/i })
    );
    expect(
      screen.getByPlaceholderText(/Filter tables or domains|Lọc nhanh tên bảng/i)
    ).toBeTruthy();

    // Collapse top toolbar (from the ⋯ menu) and verify the floating pill appears
    openMenu(MORE_BTN);
    pickMenuItem(/Collapse toolbar|Thu gọn thanh công cụ/i);
    expect(
      screen.getByRole("button", { name: /Expand toolbar|Hiện thanh công cụ đầy đủ/i })
    ).toBeTruthy();
  });

  it("opens the Popout window from the overflow menu", async () => {
    vi.mocked(erApi.openErPopoutWindow).mockResolvedValue("er-popout-conn_1");
    vi.mocked(erApi.setNativeWindowFullscreen).mockResolvedValue(undefined);

    render(<ErDiagramWorkspace connId="conn-1" dbType="postgres" database="public" />);

    await waitFor(() => {
      expect(screen.getByText("users")).toBeTruthy();
    });

    openMenu(MORE_BTN);
    pickMenuItem(/Open ER Diagram in a separate popup window|Mở Sơ đồ ER sang một cửa sổ/i);

    expect(erApi.openErPopoutWindow).toHaveBeenCalledWith(
      "conn-1",
      "postgres",
      "public"
    );
  });

  it("validates duplicate table names in the Add Table popover and creates a table", async () => {
    render(<ErDiagramWorkspace connId="conn-1" dbType="postgres" database="public" />);

    await waitFor(() => {
      expect(screen.getByText("users")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /^Add Table|^Thêm bảng/i }));
    const nameInput = screen.getByPlaceholderText(/Enter table name|Nhập tên bảng/i);

    fireEvent.change(nameInput, { target: { value: "Users" } });
    expect(screen.getByRole("alert").textContent).toMatch(/already exists|Đã có bảng/i);
    expect(
      (screen.getByRole("button", { name: /Create table|Tạo bảng/i }) as HTMLButtonElement)
        .disabled
    ).toBe(true);

    fireEvent.change(nameInput, { target: { value: "invoices" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Create table|Tạo bảng/i }));

    // New table is added and its designer drawer opens
    await waitFor(() => {
      expect(screen.getByDisplayValue("invoices")).toBeTruthy();
    });
  });

  it("normalizes saved layoutMode so layout <select> value and selected option text match without ambiguity", async () => {
    vi.mocked(erApi.loadErLayout).mockResolvedValue(
      JSON.stringify({
        nodes: [
          { id: "users", position: { x: 80, y: 80 } },
          { id: "orders", position: { x: 480, y: 80 } },
        ],
        layoutMode: "Hub & Spoke",
        edgeStyle: "Curved",
        userArranged: true,
      })
    );

    render(<ErDiagramWorkspace connId="conn-1" dbType="postgres" database="public" />);

    await waitFor(() => {
      expect(screen.getByText("users")).toBeTruthy();
    });

    // Active layout / edge options are marked with a check icon in the Layout menu
    const activeItems = () =>
      screen
        .getAllByRole("menuitem")
        .filter((el) => el.querySelector("svg") && !/Clean|Arrange|Prompt/i.test(el.textContent || ""))
        .map((el) => el.textContent);

    openMenu(LAYOUT_BTN);
    const initial = activeItems();
    expect(initial.some((x) => /Hub & Spoke|Tâm vệ tinh/i.test(x || ""))).toBe(true);
    expect(initial.some((x) => /Curved|Đường cong/i.test(x || ""))).toBe(true);

    // Switching layout updates the checked option
    pickMenuItem(/Compact Grid|Lưới gọn/i);
    openMenu(LAYOUT_BTN);
    await waitFor(() => {
      expect(
        activeItems().some((x) => /Compact Grid|Lưới gọn/i.test(x || ""))
      ).toBe(true);
    });
  });

  it("provides accessible aria-label and title on search clear, navigator close, and navigator filter clear buttons", async () => {
    render(<ErDiagramWorkspace connId="conn-1" dbType="postgres" database="public" />);

    await waitFor(() => {
      expect(screen.getByText("users")).toBeTruthy();
    });

    // 1. Global search clear button
    const searchInput = screen.getByPlaceholderText(
      /Search tables or columns|Tìm bảng hoặc cột/i
    );
    fireEvent.change(searchInput, { target: { value: "users" } });

    const clearSearchBtn = screen.getByRole("button", {
      name: /^(Clear|Xóa)$/i,
    });
    fireEvent.click(clearSearchBtn);
    expect((searchInput as HTMLInputElement).value).toBe("");

    // 2. Open Navigator and test navigator filter clear button + close button
    fireEvent.click(
      screen.getByRole("button", { name: /Table & Domain Navigator|Điều hướng nhanh Bảng/i })
    );

    const navFilterInput = screen.getByPlaceholderText(
      /Filter tables or domains|Lọc nhanh tên bảng/i
    );
    fireEvent.change(navFilterInput, { target: { value: "ord" } });

    const clearNavFilterBtn = within(screen.getByRole("navigation")).getByRole(
      "button",
      { name: /^(Clear|Xóa)$/i }
    );
    fireEvent.click(clearNavFilterBtn);
    expect((navFilterInput as HTMLInputElement).value).toBe("");

    const closeNavBtn = screen.getByRole("button", {
      name: /Close navigator|Đóng bộ điều hướng/i,
    });
    fireEvent.click(closeNavBtn);
    expect(
      screen.queryByPlaceholderText(
        /Filter tables or domains|Lọc nhanh tên bảng/i
      )
    ).toBeNull();
  });

  it("shows Overview Orientation Prompt and auto-opens Navigator when fitted zoom is below readability threshold on dense schemas", async () => {
    const denseTables = Array.from({ length: 40 }, (_, i) => ({
      table_name: `table_${i + 1}`,
      columns: Array.from({ length: 10 }, (__, cIdx) => ({
        name: cIdx === 0 ? "id" : `col_${cIdx}`,
        data_type: cIdx === 0 ? "integer" : "varchar(255)",
        nullable: cIdx !== 0,
        is_pk: cIdx === 0,
      })),
    }));
    vi.mocked(schemaApi.describeSchema).mockResolvedValue(denseTables);
    vi.mocked(schemaApi.listAllForeignKeys).mockResolvedValue({});

    render(<ErDiagramWorkspace connId="conn-dense" dbType="postgres" database="public" />);

    await waitFor(
      () => {
        expect(screen.getByTestId("er-overview-prompt")).toBeTruthy();
      },
      { timeout: 10000 }
    );

    const banner = screen.getByTestId("er-overview-prompt");
    expect(banner.textContent).toMatch(
      /Select a domain or search a table to inspect|Chọn một phân hệ hoặc tìm kiếm bảng để xem chi tiết/i
    );

    // Navigator should have auto-opened for dense schema at low zoom
    expect(
      screen.getByPlaceholderText(/Filter tables or domains|Lọc nhanh tên bảng/i)
    ).toBeTruthy();

    // Clicking "Zoom 100%" exits overview mode and hides the overview banner
    const zoom100Btn = screen.getByRole("button", {
      name: /Zoom 100%|Phóng 100%/i,
    });
    fireEvent.click(zoom100Btn);
    expect(screen.queryByTestId("er-overview-prompt")).toBeNull();
  }, 15000);

  it("has a single toolbar with one primary action and an overflow menu", async () => {
    render(<ErDiagramWorkspace connId="conn-1" dbType="postgres" database="public" />);

    await waitFor(() => {
      expect(screen.getByText("users")).toBeTruthy();
    });

    expect(screen.getAllByRole("toolbar")).toHaveLength(1);

    // Sync Database is the single primary CTA
    const syncBtn = screen.getByRole("button", { name: /Sync Database|Đồng bộ DB/i });
    expect(syncBtn.className).toContain("ed-btn-primary");
    expect(document.querySelectorAll("button.ed-btn-primary")).toHaveLength(1);

    // Overflow menu hosts secondary actions
    const moreBtn = screen.getByRole("button", { name: MORE_BTN });
    expect(moreBtn.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(moreBtn);
    expect(moreBtn.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu");
    expect(menu.textContent).toMatch(/Saved|Save Layout|Lưu bố cục/i);

    // Layout menu hosts layout / edge / AI actions
    fireEvent.click(moreBtn);
    openMenu(LAYOUT_BTN);
    const layoutMenu = screen.getByRole("menu");
    expect(layoutMenu.textContent).toMatch(/Clean Layout|Tự động sắp xếp/i);
    expect(layoutMenu.textContent).toMatch(/Prompt AI/i);
  });

  it("renders table nodes with crisp 2D transforms and integer pixel coordinates without 3D bitmap layer promotion", async () => {
    const { container } = render(
      <ErDiagramWorkspace connId="conn-1" dbType="postgres" database="public" />
    );

    await waitFor(() => {
      expect(screen.getByText("users")).toBeTruthy();
    });

    const userNode = container.querySelector(
      '[data-er-node-id="users"]'
    ) as HTMLElement;
    expect(userNode).toBeTruthy();
    expect(userNode.style.transform).toBe("");
    expect(userNode.style.left).toMatch(/^\d+px$/);
    expect(userNode.style.top).toMatch(/^\d+px$/);

    const nodesLayer = userNode.parentElement as HTMLElement;
    expect(nodesLayer.style.transform).toMatch(/^translate\(/);
    expect(nodesLayer.style.transform).not.toContain("translate3d");

    // Zoom in with '+' key and verify layer stays on 2D translate(...) scale(...) with will-change: auto
    fireEvent.keyDown(window, { key: "+" });
    expect(nodesLayer.style.transform).toMatch(/^translate\([^)]+\) scale\(/);
    expect(nodesLayer.style.transform).not.toContain("translate3d");
    expect(nodesLayer.style.willChange).toBe("auto");
  });

  it("passes the active ER diagram namespace to executeErSql in ForwardEngineeringModal", async () => {
    vi.mocked(erApi.executeErSql).mockResolvedValue({
      columns: [],
      rows: [],
      rows_affected: 0,
    });
    render(<ErDiagramWorkspace connId="conn-1" dbType="postgres" database="sales" />);
    await waitFor(() => {
      expect(screen.getByText("users")).toBeTruthy();
    });

    // Add a new table so ForwardEngineeringModal has pending DDL changes
    fireEvent.click(screen.getByRole("button", { name: /^Add Table|^Thêm bảng/i }));
    const nameInput = screen.getByPlaceholderText(/Enter table name|Nhập tên bảng/i);
    fireEvent.change(nameInput, { target: { value: "invoices" } });
    fireEvent.click(screen.getByRole("button", { name: /Create table|Tạo bảng/i }));

    // Open ForwardEngineeringModal via "Sync Database" CTA
    const syncBtn = screen.getByRole("button", { name: /Sync Database|Đồng bộ DB/i });
    fireEvent.click(syncBtn);

    const dialog = await screen.findByRole("dialog");
    const applyBtn = within(dialog).getByRole("button", {
      name: /Run Migration|Thực thi|Execute/i,
    });
    fireEvent.click(applyBtn);

    // Confirm modal dialog
    const confirmDialog = await screen.findByRole("alertdialog");
    const confirmBtn = within(confirmDialog).getByRole("button", {
      name: /Run Migration|Thực thi|Execute/i,
    });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(erApi.executeErSql).toHaveBeenCalledWith(
        "conn-1",
        expect.stringContaining('CREATE TABLE "invoices"'),
        "sales"
      );
    });
  });
});
