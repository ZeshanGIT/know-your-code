import {useRustSyntax} from './use-rust-syntax.js';
import React, { useEffect, useMemo, useState } from "react";
import { Folder as FolderIcon, FolderOpen, FileCode2 } from "lucide-react";
import { siRust } from "simple-icons";
import {
  VISIBILITY_ORDER,
  filterUnits,
  groupUnits,
  signatureStage,
  unitDepth,
  visibilityKey,
} from "./signature-view.js";
import { highlightRust } from "./highlight-rust.js";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import {
  TooltipProvider,
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "./ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "./ui/dropdown-menu";
function TreeProgress({ node, noun = "eligible lines" }) {
  const percent = node.total
    ? Math.min(100, (100 * node.reviewed) / node.total)
    : null;
  const label = node.total
    ? `${node.reviewed} of ${node.total} ${noun} reviewed or agent accepted`
    : `No ${noun}`;
  return (
    <span className="tree-meter" title={label}>
      <span className="tree-bar" aria-hidden="true">
        <span style={{ width: `${percent ?? 0}%` }} />
      </span>
      <span className="tree-progress" aria-label={label}>
        {percent === null ? "—" : `${Math.round(percent)}%`}
      </span>
    </span>
  );
}
export function FileTree({
  nodes,
  selected,
  onOpen,
  filter,
  highlightFiles,
  noun,
}) {
  return (
    <ul className="tree">
      {nodes
        .filter((node) => node.visible)
        .map((node) =>
          node.isFile ? (
            <li key={node.path}>
              <button
                className={
                  "tree-file " + (selected === node.path ? "active" : "")
                }
                aria-current={selected === node.path ? "page" : undefined}
                onClick={() => onOpen(node.path)}
                title={node.path}
              >
                <span className="file-icon" aria-hidden="true">
                  {node.name.endsWith(".rs") ? (
                    <svg
                      viewBox="0 0 24 24"
                      width="15"
                      height="15"
                      fill="currentColor"
                    >
                      <path d={siRust.path} />
                    </svg>
                  ) : (
                    <FileCode2 size={15} />
                  )}
                </span>
                <span className="tree-name">
                  {filter ? node.displayPath || node.path : node.name}
                </span>
                <TreeProgress node={node} noun={noun} />
                {highlightFiles.has(node.path) && (
                  <span
                    className="tree-highlight"
                    title="Contains linked highlights"
                    aria-label="Contains linked highlights"
                  >
                    ◆
                  </span>
                )}
                {node.changed > 0 && (
                  <span
                    className="tree-changed"
                    title="Context review needed"
                    aria-label="Context review needed"
                  >
                    !
                  </span>
                )}
              </button>
            </li>
          ) : (
            <li key={node.path}>
              <Folder
                node={node}
                selected={selected}
                onOpen={onOpen}
                filter={filter}
                highlightFiles={highlightFiles}
                noun={noun}
              />
            </li>
          ),
        )}
    </ul>
  );
}
function Folder({
  node,
  selected,
  onOpen,
  filter,
  highlightFiles,
  noun = "eligible lines",
}) {
  const [expanded, setExpanded] = useState(false);
  const open = Boolean(filter.trim()) || expanded;
  useEffect(() => {
    if (selected?.startsWith(node.path + "/")) setExpanded(true);
  }, [selected, node.path]);
  return (
    <>
      <button
        className="tree-folder"
        aria-expanded={open}
        onClick={() => setExpanded(!open)}
        title={`${node.reviewed} of ${node.total} ${noun} reviewed or agent accepted${node.changed ? `; ${node.changed} files need context review` : ""}`}
      >
        <span className="tree-chevron" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        <span className="folder-icon" aria-hidden="true">
          {open ? <FolderOpen size={16} /> : <FolderIcon size={16} />}
        </span>
        <span className="tree-name">{node.name}</span>
        <TreeProgress node={node} noun={noun} />
        {[...highlightFiles].some((f) => f.startsWith(node.path + "/")) && (
          <span
            className="tree-highlight"
            title="Contains linked highlights"
            aria-label="Contains linked highlights"
          >
            ◆
          </span>
        )}
        {node.changed > 0 && (
          <span
            className="tree-changed"
            title={`${node.changed} files need context review`}
            aria-label={`${node.changed} files need context review`}
          >
            !
          </span>
        )}
      </button>
      {open && (
        <FileTree
          nodes={node.children}
          selected={selected}
          onOpen={onOpen}
          filter={filter}
          highlightFiles={highlightFiles}
          noun={noun}
        />
      )}
    </>
  );
}
function RustText({ text, shield = false }) {
  const syntaxVersion=useRustSyntax();
  const tokens = useMemo(
    () => highlightRust(text, { shieldPlaceholder: shield }),
    [text, shield, syntaxVersion],
  );
  return tokens.map((token, index) => (
    <span className={token.classes || undefined} key={index}>
      {token.text}
    </span>
  ));
}
export function reviewLabel(kind) {
  return (
    {
      human: "Reviewed",
      agent: "Agent accepted",
      partial: "Partly reviewed",
      pending: "Pending",
      deferred: "Deferred",
      excluded: "Excluded",
    }[kind] ||
    kind ||
    "—"
  );
}
export function ReviewModeToggle({ mode, onChange, signaturesAvailable=true }) {
  return (
    <Tabs value={mode} onValueChange={onChange} aria-label="Review mode">
      <TabsList>
        <TabsTrigger value="lines">Lines</TabsTrigger>
        <TabsTrigger value="signatures" disabled={!signaturesAvailable}>Signatures</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

export function SignatureList({
  units,
  visibility,
  onVisibility,
  grouped,
  onGrouped,
  selected,
  onSelect,
  onClear,
  openBodies,
  onToggleBody,
  staged,
  baseline,
  path,
  eligible,
  multiSelect,
  onMultiSelect,
  onGestureStart,
  hasTextSelection,
}) {
  const shown = filterUnits(units, visibility);
  const selectedSet = new Set(selected || []);
  const present = [
    ...new Set(units.map((unit) => visibilityKey(unit.visibility))),
  ];
  const chips = [
    ...VISIBILITY_ORDER.filter((key) => present.includes(key)),
    ...present.filter((key) => !VISIBILITY_ORDER.includes(key)).sort(),
  ];
  const groups = grouped
    ? groupUnits(shown)
    : [{ visibility: "", units: shown }];
  return (
    <TooltipProvider delay={250}>
      <div
        className="sig-list"
        aria-label="Signatures"
        onPointerDownCapture={onGestureStart}
        onClick={(event) => {
          if (!event.target.closest(".sig-row") && !hasTextSelection?.()) onClear?.();
        }}
      >
        <div className="sig-filters">
          <Button
            variant="outline"
            aria-pressed={multiSelect}
            onClick={() => onMultiSelect(!multiSelect)}
          >
            Select multiple
          </Button>
          <button
            type="button"
            aria-pressed={visibility === "all"}
            onClick={() => onVisibility("all")}
          >
            All
          </button>
          {chips.map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={visibility === key}
              onClick={() => onVisibility(key)}
            >
              {key}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={grouped}
            onClick={() => onGrouped(!grouped)}
          >
            Group by visibility
          </button>
        </div>
        {groups.map((group) => (
          <div key={group.visibility || "file-order"} className="sig-group">
            {group.visibility && <h3>{group.visibility}</h3>}
            {group.units.map((unit) => {
              const stage = signatureStage(unit, {
                staged,
                baseline,
                path,
                eligible,
              });
              const stageClass =
                stage.coverage === "full"
                  ? " staged"
                  : stage.coverage === "partial"
                    ? " partly-staged"
                    : "";
              return (
                <div
                  key={unit.ord}
                  className={
                    "sig-row " +
                    (unit.state || "uncounted") +
                    stageClass +
                    (selectedSet.has(unit.ord) ? " selected" : "")
                  }
                  style={{
                    marginLeft: grouped ? 0 : unitDepth(unit, units) * 16,
                  }}
                >
                  <button
                    type="button"
                    className="sig-select"
                    id={`signature-unit-${unit.ord}`}
                    aria-pressed={selectedSet.has(unit.ord)}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelect(event, unit);
                    }}
                  >
                    {!(unit.state === "pending" && stage.label) && (
                      <Badge
                        variant="secondary"
                        className={"sig-state " + (unit.state || "uncounted")}
                      >
                        {reviewLabel(unit.state)}
                      </Badge>
                    )}
                    {stage.label && (
                      <Badge
                        variant="outline"
                        className={"sig-stage " + stage.coverage}
                      >
                        {stage.label}
                      </Badge>
                    )}
                    <span className="sig-vis">{unit.visibility}</span>
                    <span className="sig-kind">{unit.kind}</span>
                    <code>
                      <RustText text={unit.header} shield />
                    </code>
                  </button>
                  {unit.doc && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            className="sig-doc"
                            aria-label="Documentation"
                          />
                        }
                      >
                        i
                      </TooltipTrigger>
                      <TooltipContent className="doc-tooltip">
                        {unit.doc}
                      </TooltipContent>
                    </Tooltip>
                  )}
                  {unit.body && (
                    <button
                      type="button"
                      className="sig-reveal"
                      onClick={() => onToggleBody(unit.ord)}
                    >
                      {openBodies[unit.ord] ? "Hide body" : "Show body"}
                    </button>
                  )}
                  {unit.owner && (
                    <small className="sig-owner">{unit.owner}</small>
                  )}
                  {openBodies[unit.ord] && unit.body && (
                    <pre className="sig-body">
                      <RustText text={unit.body} />
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        {!shown.length && (
          <p className="tree-empty">No signatures match this filter.</p>
        )}
      </div>
    </TooltipProvider>
  );
}

export function ReviewToolbar({
  wholeFile,
  mode,
  onMode,
  label,
  count,
  ready,
  hasFile,
  busy,
  onMark,
  onStage,
  onClear,
  actor,
  staged,
  onShowStaged,
  message,
}) {
  return (
    <div className="editor-controls selection-footer">
      <div className="selection-toolbar" aria-label="Selection actions">
        <div className="selection-scope" aria-live="polite">
          <strong>{label}</strong>
          {count && <small>{count}</small>}
        </div>
        <div className="selection-buttons">
          <Button disabled={!ready} onClick={onMark}>
            {wholeFile ? "Mark file reviewed" : "Mark reviewed"}
          </Button>
          <Button variant="outline" disabled={!ready} onClick={onStage}>
            {wholeFile ? "Stage file" : "Stage"}
          </Button>
          <Button variant="ghost" disabled={!hasFile || busy} onClick={onClear}>
            Clear
          </Button>
        </div>
        <div className="selection-meta">
          <span>Recorded by {actor || "—"}</span>
          <Button variant="link" size="xs" onClick={onShowStaged}>
            {staged} staged {staged === 1 ? "range" : "ranges"}
          </Button>
        </div>
      </div>
      <span className="action-message" role="status" title={message}>
        {message}
      </span>
    </div>
  );
}

export function ViewMenu({
  theme,
  onTheme,
  onFullscreen,
  fullscreen,
  onOverview,
  focusMode,
  hasPrevious,
  showPrevious,
  onPrevious,
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
        View
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onTheme}>
          {theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onFullscreen}>
          {fullscreen ? "Exit full screen" : "Enter full screen"}
        </DropdownMenuItem>
        {focusMode && (
          <DropdownMenuItem onClick={onOverview}>
            Show overview
          </DropdownMenuItem>
        )}
        {hasPrevious && (
          <DropdownMenuItem onClick={onPrevious}>
            {showPrevious ? "Hide previous baseline" : "Show previous baseline"}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FileMenu({
  baselineUrl,
  reviewProjectUrl=null,
  liveUrl,
  hasPrevious,
  showPrevious,
  onPrevious,
  onHistory,
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" disabled={!baselineUrl && !reviewProjectUrl && !liveUrl && !hasPrevious && !onHistory} />}>
        File
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {onHistory && <DropdownMenuItem onClick={onHistory}>Review history</DropdownMenuItem>}
        {baselineUrl && (
          <DropdownMenuItem render={<a href={baselineUrl} />}>
            Open baseline in Cursor
          </DropdownMenuItem>
        )}
        {reviewProjectUrl && <DropdownMenuItem render={<a href={reviewProjectUrl} />}>Open review project in editor</DropdownMenuItem>}
        {liveUrl && (
          <DropdownMenuItem render={<a href={liveUrl} />}>
            Open live file in Cursor
          </DropdownMenuItem>
        )}
        {hasPrevious && (
          <DropdownMenuItem onClick={onPrevious}>
            {showPrevious ? "Hide previous baseline" : "Show previous baseline"}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
