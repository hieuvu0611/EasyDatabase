import type { TableSchema } from "./erStore";
import {
  CANVAS_ORIGIN_X,
  CANVAS_ORIGIN_Y,
  COL_GAP,
  NODE_MIN_WIDTH,
  ROW_GAP,
  estimateNodeDimensions,
  normalizeErLayoutMode,
  normalizeErViewMode,
  type ErDomainGroup,
  type ErDomainRegion,
  type ErEdgeStyle,
  type ErLayoutMode,
  type ErViewMode,
  type LayoutOptions,
  type VirtualEdgeSpec,
} from "./erLayoutCore";
import {
  collectLinks,
  layoutConnectedComponentHierarchical,
  layoutMasonryGrid,
  layoutRadialMode,
} from "./erLayoutAlgorithms";

const DOMAIN_CLUSTER_PALETTE = [
  "#3b82f6", // Blue
  "#8b5cf6", // Violet
  "#10b981", // Emerald
  "#f59e0b", // Amber
  "#06b6d4", // Cyan
  "#ec4899", // Pink
  "#f97316", // Orange
  "#6366f1", // Indigo
];

const SEMANTIC_DOMAIN_RULES: { label: string; color: string; reason: string; keywords: RegExp }[] = [
  {
    label: "Users & Identity",
    color: "#3b82f6",
    reason: "Identity, authentication, and access control entities",
    keywords: /(^|_)(user|users|account|accounts|profile|profiles|auth|role|roles|permission|permissions|session|sessions|token|tokens|member|members|tenant|tenants|org|organizations)($|_)/i,
  },
  {
    label: "Orders & Billing",
    color: "#10b981",
    reason: "Order fulfillment, payment transactions, and billing flow",
    keywords: /(^|_)(order|orders|payment|payments|invoice|invoices|billing|transaction|transactions|subscription|subscriptions|cart|carts|checkout|refund|refunds|ledger|wallet)($|_)/i,
  },
  {
    label: "Catalog & Inventory",
    color: "#f59e0b",
    reason: "Product catalog, categories, pricing, and stock management",
    keywords: /(^|_)(product|products|catalog|category|categories|brand|brands|item|items|sku|inventory|stock|warehouse|supplier|suppliers|variant|variants|price|pricing)($|_)/i,
  },
  {
    label: "Content & Media",
    color: "#8b5cf6",
    reason: "Editorial content, user interactions, media, and notifications",
    keywords: /(^|_)(post|posts|article|articles|comment|comments|page|pages|media|file|files|asset|assets|attachment|attachments|tag|tags|message|messages|notification|notifications)($|_)/i,
  },
  {
    label: "Operations & CRM",
    color: "#06b6d4",
    reason: "Customer relationship management, projects, and logistics",
    keywords: /(^|_)(customer|customers|client|clients|lead|leads|contact|contacts|ticket|tickets|project|projects|task|tasks|shipment|shipments|delivery|address|addresses)($|_)/i,
  },
  {
    label: "System & Analytics",
    color: "#ec4899",
    reason: "Platform configuration, audit trails, background jobs, and telemetry",
    keywords: /(^|_)(log|logs|audit|event|events|metric|metrics|setting|settings|config|configs|job|jobs|queue|webhook|webhooks|migration|migrations|flag|flags|history)($|_)/i,
  },
];

export interface ParsedPromptHints {
  layoutMode?: ErLayoutMode;
  viewMode?: ErViewMode;
  edgeStyle?: ErEdgeStyle;
  focusTables: string[];
  targetDomainCount?: number;
  isolateSystemTables?: boolean;
}

/**
 * Parses English and Vietnamese natural-language layout instructions into structured
 * ER diagram hints so both AI-assisted and offline heuristic layouts honor user intent.
 */
export function parseErLayoutPromptHints(
  prompt: string,
  tableNames: string[] = []
): ParsedPromptHints {
  const raw = (prompt || "").trim();
  if (!raw) {
    return { focusTables: [] };
  }

  const hints: ParsedPromptHints = {
    focusTables: [],
  };

  // 1. Layout mode hints (English + Vietnamese)
  if (
    /\b(radial|hub|spoke|center|central)\b|(trung tâm|tâm vệ tinh|xung quanh|quanh bảng)/i.test(
      raw
    )
  ) {
    hints.layoutMode = "radial";
  } else if (
    /\b(grid|masonry|compact grid)\b|(dạng lưới|lưới gọn|ô lưới)/i.test(raw)
  ) {
    hints.layoutMode = "grid";
  } else if (
    /\b(hierarchical|dag|hierarchy|left-to-right|left to right|top-down)\b|(phân cấp|phân tầng|trái sang phải)/i.test(
      raw
    )
  ) {
    hints.layoutMode = "hierarchical";
  }

  // 2. View mode hints (English + Vietnamese)
  if (
    /\b(compact|minimal|collapse all)\b|(thu gọn|tối giản|chỉ hiện tên)/i.test(
      raw
    )
  ) {
    hints.viewMode = "compact";
  } else if (
    /\b(keys only|only keys|primary keys|foreign keys only)\b|(chỉ hiện khóa|chỉ khóa)/i.test(
      raw
    )
  ) {
    hints.viewMode = "keys";
  } else if (
    /\b(all columns|full columns|show all)\b|(tất cả cột|đầy đủ cột)/i.test(raw)
  ) {
    hints.viewMode = "all";
  }

  // 3. Edge style hints (English + Vietnamese)
  if (/\b(bezier|curved|curve)\b|(đường cong|uốn cong)/i.test(raw)) {
    hints.edgeStyle = "bezier";
  } else if (/\b(straight|direct line)\b|(đường thẳng)/i.test(raw)) {
    hints.edgeStyle = "straight";
  } else if (
    /\b(orthogonal|smoothstep|right angle)\b|(vuông góc)/i.test(raw)
  ) {
    hints.edgeStyle = "smoothstep";
  }

  // 4. Target domain/group count (e.g. "3 domains", "2 nhóm", "4 phân hệ")
  const countMatch = raw.match(
    /(\d+)\s*(?:domains?|groups?|modules?|clusters?|nhóm|phân hệ|cụm|phân khu)/i
  );
  if (countMatch) {
    const parsedCount = parseInt(countMatch[1], 10);
    if (Number.isFinite(parsedCount) && parsedCount >= 1 && parsedCount <= 12) {
      hints.targetDomainCount = parsedCount;
    }
  }

  // 5. Isolate system/audit/log tables
  if (
    /\b(log|logs|audit|system|config|history)\b|(tách riêng|bảng phụ|hệ thống)/i.test(
      raw
    )
  ) {
    hints.isolateSystemTables = true;
  }

  // 6. Focus table names mentioned in prompt (ordered by appearance in prompt)
  const matchedTables: { name: string; index: number }[] = [];
  for (const tName of tableNames) {
    if (!tName) continue;
    const escaped = tName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(?:^|[^a-zA-Z0-9_])${escaped}(?=$|[^a-zA-Z0-9_])`, "i");
    const m = regex.exec(raw);
    if (m) {
      matchedTables.push({ name: tName, index: m.index });
    }
  }
  matchedTables.sort((a, b) => a.index - b.index);
  hints.focusTables = matchedTables.map((m) => m.name);

  return hints;
}

/**
 * Deterministic smart domain clustering based on semantic table naming + FK graph affinity.
 * Used both as an instant fallback if AI is not configured and to categorize any tables
 * omitted from an AI response.
 */
export function buildHeuristicDomains(
  tables: TableSchema[],
  virtualEdges: VirtualEdgeSpec[] = [],
  customPrompt?: string
): ErDomainGroup[] {
  if (tables.length === 0) return [];

  const hints = customPrompt
    ? parseErLayoutPromptHints(
        customPrompt,
        tables.map((t) => t.name)
      )
    : { focusTables: [] };

  const links = collectLinks(tables, virtualEdges, true);
  const assignedDomain = new Map<string, string>();
  const domainColorMap = new Map<string, string>();
  const domainReasonMap = new Map<string, string>();

  // Step 1: Match semantic domain rules
  for (const t of tables) {
    for (const rule of SEMANTIC_DOMAIN_RULES) {
      if (rule.keywords.test(t.name)) {
        assignedDomain.set(t.name, rule.label);
        domainColorMap.set(rule.label, rule.color);
        domainReasonMap.set(rule.label, rule.reason);
        break;
      }
    }
  }

  // Step 2: Prefix-based grouping for unmatched tables that share a prefix (e.g. `hr_employees`, `hr_payroll`)
  const prefixBuckets = new Map<string, string[]>();
  for (const t of tables) {
    if (assignedDomain.has(t.name)) continue;
    if (t.name.includes("_")) {
      const prefix = t.name.split("_")[0].toLowerCase();
      if (prefix.length >= 2 && prefix !== "tbl" && prefix !== "tb") {
        const list = prefixBuckets.get(prefix) || [];
        list.push(t.name);
        prefixBuckets.set(prefix, list);
      }
    }
  }
  for (const [prefix, names] of prefixBuckets.entries()) {
    if (names.length >= 2) {
      const label = `${prefix.charAt(0).toUpperCase()}${prefix.slice(1)} Module`;
      domainReasonMap.set(
        label,
        `Grouped by shared '${prefix}_' table prefix and FK relationships`
      );
      for (const n of names) {
        assignedDomain.set(n, label);
      }
    }
  }

  // Step 3: Propagate domain labels across FK links (2 passes) so child/join tables join their parent's domain
  for (let pass = 0; pass < 2; pass++) {
    for (const l of links) {
      const pDom = assignedDomain.get(l.parent);
      const cDom = assignedDomain.get(l.child);
      if (pDom && !cDom) {
        assignedDomain.set(l.child, pDom);
      } else if (cDom && !pDom) {
        assignedDomain.set(l.parent, cDom);
      }
    }
  }

  // Step 4: Group any remaining connected components into their own domain or "Core Entities"
  const adj = new Map<string, Set<string>>();
  for (const t of tables) adj.set(t.name, new Set());
  for (const l of links) {
    adj.get(l.parent)?.add(l.child);
    adj.get(l.child)?.add(l.parent);
  }

  let customIdx = 1;
  for (const t of tables) {
    if (assignedDomain.has(t.name)) continue;
    const nbrs = adj.get(t.name);
    if (nbrs && nbrs.size > 0) {
      // Check if any neighbor already has a domain
      let foundNbrDomain: string | undefined;
      for (const nb of nbrs) {
        if (assignedDomain.has(nb)) {
          foundNbrDomain = assignedDomain.get(nb);
          break;
        }
      }
      const label =
        foundNbrDomain ||
        (customIdx === 1 ? "Core Domain" : `Domain Group ${customIdx++}`);
      if (!domainReasonMap.has(label)) {
        domainReasonMap.set(
          label,
          "Grouped by foreign-key graph connectivity and entity affinity"
        );
      }
      assignedDomain.set(t.name, label);
      for (const nb of nbrs) {
        if (!assignedDomain.has(nb)) assignedDomain.set(nb, label);
      }
    } else {
      const label = "General & Lookup";
      if (!domainReasonMap.has(label)) {
        domainReasonMap.set(label, "Standalone lookup and utility tables");
      }
      assignedDomain.set(t.name, label);
    }
  }

  if (hints.isolateSystemTables) {
    for (const t of tables) {
      if (
        /(log|logs|audit|system|config|setting|settings|history|metric|metrics)/i.test(
          t.name
        )
      ) {
        assignedDomain.set(t.name, "System & Analytics");
        domainColorMap.set("System & Analytics", "#ec4899");
        domainReasonMap.set(
          "System & Analytics",
          "Isolated system, configuration, and audit tables per prompt"
        );
      }
    }
  }

  const grouped = new Map<string, string[]>();
  for (const t of tables) {
    const dom = assignedDomain.get(t.name) || "Core Domain";
    const list = grouped.get(dom) || [];
    list.push(t.name);
    grouped.set(dom, list);
  }

  let paletteIdx = 0;
  let result: ErDomainGroup[] = [];
  for (const [name, tableList] of grouped.entries()) {
    const color =
      domainColorMap.get(name) ||
      DOMAIN_CLUSTER_PALETTE[paletteIdx++ % DOMAIN_CLUSTER_PALETTE.length];
    result.push({
      name,
      color,
      tables: tableList,
      reason:
        domainReasonMap.get(name) ||
        "Grouped by domain affinity and FK relationships",
    });
  }

  // Apply focusTables hints: prioritize domains containing focusTables and set tier 0 for focusTables
  if (hints.focusTables.length > 0) {
    const focusSet = new Set(hints.focusTables);
    result = result.map((dom) => {
      const domFocus = dom.tables.filter((t) => focusSet.has(t));
      if (domFocus.length === 0) return dom;

      const reorderedTables = [
        ...domFocus,
        ...dom.tables.filter((t) => !focusSet.has(t)),
      ];
      const tiers: Record<string, number> = { ...(dom.table_tiers || {}) };
      for (const tName of reorderedTables) {
        if (focusSet.has(tName)) {
          tiers[tName] = 0;
        } else if (tiers[tName] === undefined) {
          const isDirectNbr = domFocus.some((ft) => adj.get(ft)?.has(tName));
          tiers[tName] = isDirectNbr ? 1 : 2;
        }
      }
      return {
        ...dom,
        tables: reorderedTables,
        table_tiers: tiers,
        reason: `Prioritized focus on ${domFocus.join(", ")} — ${
          dom.reason || "Grouped by domain affinity"
        }`,
      };
    });

    result.sort((a, b) => {
      const aFocusIdx = hints.focusTables.findIndex((ft) =>
        a.tables.includes(ft)
      );
      const bFocusIdx = hints.focusTables.findIndex((ft) =>
        b.tables.includes(ft)
      );
      if (aFocusIdx !== -1 && bFocusIdx !== -1) return aFocusIdx - bFocusIdx;
      if (aFocusIdx !== -1) return -1;
      if (bFocusIdx !== -1) return 1;
      return 0;
    });
  }

  // Apply targetDomainCount constraint if specified in prompt
  if (hints.targetDomainCount && hints.targetDomainCount >= 1) {
    const targetK = Math.min(hints.targetDomainCount, tables.length);

    // Merge smallest domains if we have more than targetK
    while (result.length > targetK && result.length >= 2) {
      let smallestIdx = result.length - 1;
      for (let i = result.length - 1; i >= 1; i--) {
        if (result[i].tables.length < result[smallestIdx].tables.length) {
          smallestIdx = i;
        }
      }
      const [removed] = result.splice(smallestIdx, 1);
      const mergeIntoIdx = Math.max(0, smallestIdx - 1);
      const targetDom = result[mergeIntoIdx];
      targetDom.tables = [...targetDom.tables, ...removed.tables];
      if (removed.table_tiers || targetDom.table_tiers) {
        targetDom.table_tiers = {
          ...(targetDom.table_tiers || {}),
          ...(removed.table_tiers || {}),
        };
      }
    }

    // Split largest domains if we have fewer than targetK and enough tables
    while (result.length < targetK) {
      let largestIdx = -1;
      let maxLen = 1;
      for (let i = 0; i < result.length; i++) {
        if (result[i].tables.length > maxLen) {
          maxLen = result[i].tables.length;
          largestIdx = i;
        }
      }
      if (largestIdx === -1) break;

      const sourceDom = result[largestIdx];
      const splitPoint = Math.ceil(sourceDom.tables.length / 2);
      const firstHalf = sourceDom.tables.slice(0, splitPoint);
      const secondHalf = sourceDom.tables.slice(splitPoint);
      sourceDom.tables = firstHalf;

      result.splice(largestIdx + 1, 0, {
        name: `${sourceDom.name} (${result.length + 1})`,
        color:
          DOMAIN_CLUSTER_PALETTE[
            (result.length + paletteIdx++) % DOMAIN_CLUSTER_PALETTE.length
          ],
        tables: secondHalf,
        reason: sourceDom.reason || "Grouped by domain affinity and FK relationships",
      });
    }
  }

  return result;
}

/**
 * Computes a domain-clustered ER layout where each domain is laid out hierarchically
 * inside its own visual zone (`ErDomainRegion`) and domain zones are packed into a
 * readable 16:10 bento grid with zero overlaps.
 */
export function computeDomainClusterLayout(
  tables: TableSchema[],
  rawDomains: ErDomainGroup[],
  options?: LayoutOptions
): {
  positions: Record<string, { x: number; y: number }>;
  nodeColors: Record<string, string>;
  nodeDomains: Record<string, string>;
  domainRegions: ErDomainRegion[];
  domains: ErDomainGroup[];
} {
  if (tables.length === 0) {
    return {
      positions: {},
      nodeColors: {},
      nodeDomains: {},
      domainRegions: [],
      domains: [],
    };
  }

  const mode = normalizeErLayoutMode(options?.mode, "hierarchical");
  const viewMode = normalizeErViewMode(options?.viewMode, "all");
  const expandedTables = options?.expandedTables ?? new Set<string>();
  const virtualEdges = options?.virtualEdges ?? [];
  const inferImplicit = options?.inferImplicitRelations ?? true;

  const tableMap = new Map<string, TableSchema>(tables.map((t) => [t.name, t]));
  const dims = new Map<string, { width: number; height: number }>();
  for (const t of tables) {
    dims.set(
      t.name,
      estimateNodeDimensions(t, {
        viewMode,
        isExpanded: expandedTables.has(t.name),
      })
    );
  }

  const allLinks = collectLinks(tables, virtualEdges, inferImplicit);
  const degreeMap = new Map<string, number>();
  for (const t of tables) degreeMap.set(t.name, 0);
  for (const l of allLinks) {
    degreeMap.set(l.parent, (degreeMap.get(l.parent) || 0) + 1);
    degreeMap.set(l.child, (degreeMap.get(l.child) || 0) + 1);
  }

  // Normalize domains so every table is assigned to exactly one domain
  const seenTables = new Set<string>();
  const normalizedDomains: ErDomainGroup[] = [];

  rawDomains.forEach((dom, idx) => {
    const validTables = (dom.tables || []).filter(
      (tName) => tableMap.has(tName) && !seenTables.has(tName)
    );
    if (validTables.length === 0) return;
    for (const tName of validTables) seenTables.add(tName);
    normalizedDomains.push({
      name: (dom.name || `Domain ${idx + 1}`).trim(),
      color:
        dom.color && /^#[0-9a-fA-F]{6}$/.test(dom.color)
          ? dom.color
          : DOMAIN_CLUSTER_PALETTE[idx % DOMAIN_CLUSTER_PALETTE.length],
      tables: validTables,
      reason: dom.reason,
      table_tiers: dom.table_tiers,
    });
  });

  // Assign any omitted tables to the domain of their FK neighbor or a fallback domain
  const missingTables = tables
    .map((t) => t.name)
    .filter((name) => !seenTables.has(name));

  if (missingTables.length > 0) {
    if (normalizedDomains.length === 0) {
      normalizedDomains.push(...buildHeuristicDomains(tables, virtualEdges));
    } else {
      const leftover: string[] = [];
      for (const mName of missingTables) {
        const linkedDom = normalizedDomains.find((d) =>
          allLinks.some(
            (l) =>
              (l.parent === mName && d.tables.includes(l.child)) ||
              (l.child === mName && d.tables.includes(l.parent))
          )
        );
        if (linkedDom) {
          linkedDom.tables.push(mName);
        } else {
          leftover.push(mName);
        }
      }
      if (leftover.length > 0) {
        normalizedDomains.push({
          name: "Other Tables",
          color:
            DOMAIN_CLUSTER_PALETTE[
              normalizedDomains.length % DOMAIN_CLUSTER_PALETTE.length
            ],
          tables: leftover,
        });
      }
    }
  }

  const DOMAIN_PAD_X = 36;
  const DOMAIN_PAD_TOP = 58;
  const DOMAIN_PAD_BOTTOM = 36;
  const DOMAIN_GAP_X = 110;
  const DOMAIN_GAP_Y = 110;

  // Layout each domain internally in local coordinates (0, 0)
  const localClusters = normalizedDomains.map((dom, idx) => {
    const domSet = new Set(dom.tables);
    const domLinks = allLinks.filter(
      (l) => domSet.has(l.parent) && domSet.has(l.child)
    );

    const hasAiTiers =
      dom.table_tiers &&
      Object.keys(dom.table_tiers).some((k) => domSet.has(k));

    let internalLayout: { positions: Record<string, { x: number; y: number }> };

    if (mode === "grid") {
      internalLayout = layoutMasonryGrid(
        dom.tables,
        dims,
        degreeMap,
        0,
        0,
        Math.max(1, Math.min(3, Math.ceil(Math.sqrt(dom.tables.length))))
      );
    } else if (mode === "radial" && dom.tables.length >= 3 && domLinks.length > 0) {
      const domTableSchemas = dom.tables
        .map((tName) => tableMap.get(tName))
        .filter((t): t is TableSchema => Boolean(t));
      const rawRadial = layoutRadialMode(
        domTableSchemas,
        domLinks,
        dims,
        degreeMap
      );
      const vals = Object.values(rawRadial);
      const minX = vals.length > 0 ? Math.min(...vals.map((p) => p.x)) : 0;
      const minY = vals.length > 0 ? Math.min(...vals.map((p) => p.y)) : 0;
      const shifted: Record<string, { x: number; y: number }> = {};
      for (const [k, p] of Object.entries(rawRadial)) {
        shifted[k] = {
          x: Math.max(0, p.x - minX),
          y: Math.max(0, p.y - minY),
        };
      }
      internalLayout = { positions: shifted };
    } else if (hasAiTiers && dom.table_tiers) {
      // Combine AI-assigned tiers (0..4) with FK parent->child topological constraint
      const tierMap = new Map<string, number>();
      dom.tables.forEach((tName, tIdx) => {
        const rawTier = dom.table_tiers?.[tName];
        const baseTier =
          typeof rawTier === "number" && Number.isFinite(rawTier)
            ? Math.max(0, Math.min(5, Math.round(rawTier)))
            : Math.min(3, Math.floor(tIdx / Math.max(1, Math.ceil(dom.tables.length / 3))));
        tierMap.set(tName, baseTier);
      });

      for (let pass = 0; pass < 3; pass++) {
        for (const l of domLinks) {
          const pTier = tierMap.get(l.parent) ?? 0;
          const cTier = tierMap.get(l.child) ?? 0;
          if (cTier <= pTier && pTier < 5) {
            tierMap.set(l.child, pTier + 1);
          }
        }
      }

      // Group tables by tier and wrap tall columns (>4 tables per column)
      const sortedTiers = [...new Set(tierMap.values())].sort((a, b) => a - b);
      const columns: string[][] = [];
      for (const tierVal of sortedTiers) {
        const tablesInTier = dom.tables.filter((t) => tierMap.get(t) === tierVal);
        const MAX_PER_COL = 4;
        for (let i = 0; i < tablesInTier.length; i += MAX_PER_COL) {
          columns.push(tablesInTier.slice(i, i + MAX_PER_COL));
        }
      }

      const localPos: Record<string, { x: number; y: number }> = {};
      let colX = 0;
      for (const colTables of columns) {
        let rowY = 0;
        let colMaxW = NODE_MIN_WIDTH;
        for (const tName of colTables) {
          const d = dims.get(tName) || { width: 300, height: 220 };
          localPos[tName] = { x: colX, y: rowY };
          rowY += d.height + ROW_GAP;
          if (d.width > colMaxW) colMaxW = d.width;
        }
        colX += colMaxW + COL_GAP;
      }
      internalLayout = { positions: localPos };
    } else if (domLinks.length > 0) {
      internalLayout = layoutConnectedComponentHierarchical(
        dom.tables,
        domLinks,
        dims,
        0,
        0
      );
    } else {
      internalLayout = layoutMasonryGrid(
        dom.tables,
        dims,
        degreeMap,
        0,
        0,
        Math.max(1, Math.min(3, Math.ceil(Math.sqrt(dom.tables.length))))
      );
    }

    // Compute exact bounding box of local positions
    let maxRight = NODE_MIN_WIDTH;
    let maxBottom = 180;
    for (const tName of dom.tables) {
      const p = internalLayout.positions[tName] || { x: 0, y: 0 };
      const d = dims.get(tName) || { width: 300, height: 220 };
      if (p.x + d.width > maxRight) maxRight = p.x + d.width;
      if (p.y + d.height > maxBottom) maxBottom = p.y + d.height;
    }

    const boxWidth = maxRight + DOMAIN_PAD_X * 2;
    const boxHeight = maxBottom + DOMAIN_PAD_TOP + DOMAIN_PAD_BOTTOM;

    return {
      id: `domain-${idx}-${dom.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      domain: dom,
      localPositions: internalLayout.positions,
      boxWidth,
      boxHeight,
    };
  });

  // Pack domain clusters into a balanced 2D bento grid (~16:10 aspect ratio)
  const totalArea = localClusters.reduce(
    (sum, c) => sum + (c.boxWidth + DOMAIN_GAP_X) * (c.boxHeight + DOMAIN_GAP_Y),
    0
  );
  const targetRowWidth = Math.max(
    920,
    Math.min(3200, Math.round(Math.sqrt(totalArea * 1.45)))
  );

  const positions: Record<string, { x: number; y: number }> = {};
  const nodeColors: Record<string, string> = {};
  const nodeDomains: Record<string, string> = {};
  const domainRegions: ErDomainRegion[] = [];

  let cursorX = CANVAS_ORIGIN_X;
  let cursorY = CANVAS_ORIGIN_Y;
  let currentRowHeight = 0;

  for (const cluster of localClusters) {
    if (
      cursorX > CANVAS_ORIGIN_X &&
      cursorX + cluster.boxWidth > CANVAS_ORIGIN_X + targetRowWidth
    ) {
      cursorX = CANVAS_ORIGIN_X;
      cursorY += currentRowHeight + DOMAIN_GAP_Y;
      currentRowHeight = 0;
    }

    const regionX = cursorX;
    const regionY = cursorY;

    for (const tName of cluster.domain.tables) {
      const localPos = cluster.localPositions[tName] || { x: 0, y: 0 };
      positions[tName] = {
        x: Math.round(regionX + DOMAIN_PAD_X + localPos.x),
        y: Math.round(regionY + DOMAIN_PAD_TOP + localPos.y),
      };
      nodeColors[tName] = cluster.domain.color;
      nodeDomains[tName] = cluster.domain.name;
    }

    domainRegions.push({
      id: cluster.id,
      name: cluster.domain.name,
      color: cluster.domain.color,
      x: regionX,
      y: regionY,
      width: cluster.boxWidth,
      height: cluster.boxHeight,
      tableCount: cluster.domain.tables.length,
      reason: cluster.domain.reason,
    });

    cursorX += cluster.boxWidth + DOMAIN_GAP_X;
    if (cluster.boxHeight > currentRowHeight) {
      currentRowHeight = cluster.boxHeight;
    }
  }

  return {
    positions,
    nodeColors,
    nodeDomains,
    domainRegions,
    domains: normalizedDomains,
  };
}

