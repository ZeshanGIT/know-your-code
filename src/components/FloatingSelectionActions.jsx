import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Layers, MessageSquarePlus, MoreHorizontal, X, Clipboard, Code2, Monitor, Clock, RotateCcw, SlidersHorizontal, GripHorizontal } from "lucide-react";
import ToolbarCustomization from "./ToolbarCustomization.jsx";
import { DEFAULT_PINNED } from "./toolbar-preferences.js";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { placeSelectionBar, toolbarFractionAt } from "./selection-placement.js";

function IconAction({ label, icon: Icon, onClick, disabled, primary = false, href }) {
  const button = <Button type={href ? undefined : "button"} nativeButton={!href} render={href ? <a href={href} /> : undefined}
    variant={primary ? "default" : "ghost"} size="icon-sm" aria-label={label}
    disabled={disabled} onClick={onClick}><Icon size={16} aria-hidden="true" /></Button>;
  return <TooltipProvider delay={500} timeout={0}><Tooltip><TooltipTrigger render={<span className="floating-icon-target" tabIndex={disabled ? 0 : undefined} aria-label={disabled ? label : undefined} />}>
    {button}
  </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip></TooltipProvider>;
}

export default function FloatingSelectionActions({
  editorRef,
  pinned = DEFAULT_PINNED,
  onSavePinned,
  anchorFraction = 0.5,
  onSaveAnchor,
  composer,
  active,
  contextKey,
  anchorId,
  scope,
  count,
  ready,
  annotationReady = ready,
  annotationEnabled = true,
  canCopy,
  disabledReason,
  busy,
  onAction,
  onClear,
  onReturn,
  reviewEditorUrl,
  liveEditorUrl,
  editorName = "Cursor",
  reviewEditorReason,
  liveEditorReason,
  snapshot,
  entryRef,
  hidden,
}) {
  const barRef = useRef(null);
  const moreButtonRef = useRef(null);
  const scopeRef = useRef(snapshot);
  const interaction = useRef(null);
  const freezePointer = useRef(false);
  const freezeMenu = useRef(false);
  const frame = useRef(0);
  const releaseFrame = useRef(0);
  const updateRef = useRef(null);
  const returnButtonRef = useRef(null);
  const viewportRef = useRef(null);
  const [placement, setPlacement] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [reposition, setReposition] = useState(null);
  const [repositionSaving, setRepositionSaving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [repositionError, setRepositionError] = useState("");
  const drag = useRef(null);
  const [present, setPresent] = useState(active);
  const [revealed, setRevealed] = useState(false);
  const previousContext = useRef(contextKey);
  const lastView = useRef(null);
  if (active) {
    lastView.current = { contextKey, scope, count, ready, annotationReady, annotationEnabled, canCopy, disabledReason, busy,
      reviewEditorUrl, liveEditorUrl, editorName, reviewEditorReason, liveEditorReason };
  }
  const view = active ? lastView.current : lastView.current?.contextKey === contextKey ? lastView.current : null;
  scopeRef.current = snapshot;

  function applyPlacement(result) {
    const remainsOffscreen = result.mode === "edge" || Boolean(result.offscreen);
    if (!remainsOffscreen && document.activeElement === returnButtonRef.current) {
      barRef.current?.querySelector('.floating-buttons button:not([disabled]), .floating-buttons a[href]')?.focus({ preventScroll: true });
    }
    setPlacement((previous) =>
      JSON.stringify(previous) === JSON.stringify(result) ? previous : result,
    );
  }

  function update() {
    if (!active || hidden) return;
    const editor = editorRef.current;
    const bar = barRef.current;
    const anchor = anchorId && document.getElementById(anchorId);
    const scroller = editor?.querySelector(".code,.sig-list");
    if (!editor || !bar || !scroller) return;
    const rect = scroller.getBoundingClientRect();
    const vv = window.visualViewport;
    const mobile = window.innerWidth <= 800;
    // Fixed viewport coordinates allow horizontal placement outside the reader.
    const fixed = true;
    const viewportLeft = vv?.offsetLeft ?? 0, viewportTop = vv?.offsetTop ?? 0;
    const viewportRight = viewportLeft + (vv?.width ?? window.innerWidth);
    const viewportBottom = viewportTop + (vv?.height ?? window.innerHeight);
    const left = Math.max(rect.left, viewportLeft);
    const top = mobile && composer ? viewportTop : Math.max(rect.top, viewportTop);
    const right = Math.min(rect.right, viewportRight);
    const bottom = mobile && composer ? viewportBottom : Math.min(rect.bottom, viewportBottom);
    const visible = { left, top, right, bottom, width: Math.max(0, right-left), height: Math.max(0, bottom-top) };
    const bounds = bar.getBoundingClientRect();
    const viewport = [window.innerWidth, visible.left, visible.top, visible.width, visible.height, bounds.width, bounds.height].join(":");
    const reflowed = viewportRef.current !== viewport;
    viewportRef.current = viewport;
    const fits = bounds.left >= viewportLeft + 8 && bounds.right <= viewportRight - 8 && bounds.top >= visible.top && bounds.bottom <= visible.bottom;
    if (reposition === null && (freezePointer.current || freezeMenu.current) && !reflowed && fits) return;
    const result = placeSelectionBar(visible, anchor?.getBoundingClientRect(), bounds, {
      anchorFraction: reposition ?? anchorFraction, viewportWidth: window.innerWidth, viewportLeft, viewportRight, dock: mobile,
    });
    if (result.mode === "anchored" || result.mode === "edge") {
      result.left += visible.left;
      result.top += visible.top;
      result.fixed = fixed;
      if (fixed && anchor) {
        const source = anchor.getBoundingClientRect();
        const edge = source.bottom <= rect.top ? "top" : source.top >= rect.bottom ? "bottom" : null;
        result.mode = edge ? "edge" : "anchored";
        if (edge) result.edge = edge; else delete result.edge;
      }
    }
    applyPlacement(result);
  }

  updateRef.current = update;

  function schedule() {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => updateRef.current?.());
  }

  useLayoutEffect(() => {
    if (previousContext.current === contextKey) return;
    previousContext.current = contextKey;
    setMenuOpen(false);
    setCustomizeOpen(false);
    setReposition(null);
    setRepositionError("");
    freezePointer.current = false;
    freezeMenu.current = false;
    interaction.current = null;
    viewportRef.current = null;
    setPlacement(null);
    setRevealed(false);
  }, [contextKey]);

  useLayoutEffect(() => {
    if (!active || hidden) return;
    const editor = editorRef.current;
    const scroller = editor?.querySelector(".code,.sig-list");
    // A synchronous layout read prevents the first frame appearing in a dock.
    update();
    scroller?.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    window.visualViewport?.addEventListener("resize", schedule, { passive: true });
    window.visualViewport?.addEventListener("scroll", schedule, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    if (editor) observer?.observe(editor);
    if (barRef.current) observer?.observe(barRef.current);
    if (scroller) observer?.observe(scroller);
    return () => {
      scroller?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
      observer?.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, [editorRef, anchorId, scope, count, hidden, active, present, contextKey, placement?.maxWidth, placement?.maxHeight, anchorFraction, reposition, Boolean(composer)]);

  useLayoutEffect(() => {
    if (active) {
      setPresent(true);
      return;
    }
    setMenuOpen(false);
    setCustomizeOpen(false);
    setReposition(null);
    setRepositionError("");
    setDragging(false);
    drag.current = null;
    freezePointer.current = false;
    freezeMenu.current = false;
    interaction.current = null;
    setRevealed(false);
    const timer = setTimeout(() => setPresent(false), 160);
    return () => clearTimeout(timer);
  }, [active, contextKey]);

  useLayoutEffect(() => {
    if (hidden) {
      setReposition(null);
      setRepositionError("");
      setDragging(false);
      drag.current = null;
      setMenuOpen(false);
      setCustomizeOpen(false);
      freezePointer.current = false;
      freezeMenu.current = false;
      interaction.current = null;
      cancelAnimationFrame(frame.current);
      setPlacement(null);
      setRevealed(false);
    }
  }, [hidden]);

  useLayoutEffect(() => {
    if (!active || hidden || !placement) return;
    const revealFrame = requestAnimationFrame(() => setRevealed(true));
    return () => cancelAnimationFrame(revealFrame);
  }, [active, hidden, Boolean(placement), contextKey]);

  useEffect(() => {
    if (!active || hidden) return;
    function release() {
      cancelAnimationFrame(releaseFrame.current);
      releaseFrame.current = requestAnimationFrame(() => {
        freezePointer.current = false;
        schedule();
      });
    }
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", release);
      cancelAnimationFrame(releaseFrame.current);
    };
  }, [active, hidden]);

  useEffect(() => {
    if (reposition === null) return;
    function cancelPreview(event) {
      if (event.key !== "Escape" || repositionSaving || event.defaultPrevented ||
          event.target?.closest?.('input,textarea,select,[contenteditable="true"],[role="dialog"],[role="menu"]')) return;
      event.preventDefault(); event.stopPropagation();
      drag.current = null; setDragging(false); setReposition(null); setRepositionError("");
    }
    window.addEventListener("keydown", cancelPreview, true);
    return () => window.removeEventListener("keydown", cancelPreview, true);
  }, [reposition, repositionSaving]);

  const offscreen = placement?.mode === "edge" || Boolean(placement?.offscreen);
  useLayoutEffect(() => {
    if (active && !offscreen && document.activeElement === returnButtonRef.current) {
      barRef.current?.querySelector('.floating-buttons button:not([disabled]), .floating-buttons a[href]')?.focus({ preventScroll: true });
    }
  }, [offscreen, active]);

  function activate(action) {
    onAction(action, interaction.current ?? scopeRef.current);
  }

  function handleKeyDown(event) {
    if (!event.currentTarget.contains(event.target) || event.target.closest(".annotation-composer")) return;
    if (reposition !== null && event.key === "Escape" && !repositionSaving) {
      event.preventDefault(); event.stopPropagation(); drag.current = null; setDragging(false); setReposition(null); setRepositionError(""); return;
    }
    if (event.target.closest(".floating-reposition")) return;
    if (event.key === "Enter" || event.key === " ") interaction.current = scopeRef.current;
    const buttons = [...event.currentTarget.querySelectorAll("button:not([disabled]), a[href]")];
    const current = buttons.indexOf(document.activeElement);
    if (event.key === "Tab" && event.shiftKey && current === 0) {
      event.preventDefault();
      onReturn();
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    if (current < 0 || !buttons.length) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (current + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
  }

  if (hidden || (!active && !present) || !view) return null;
  const positioned = Boolean(placement);
  const interactive = active && positioned && revealed;
  const actions = [
    { id: "human", label: "Mark reviewed", icon: Check, disabled: !view.ready, reason: view.busy ? "Saving selection" : view.disabledReason },
    { id: "stage", label: "Stage selection", icon: Layers, disabled: !view.ready, reason: view.busy ? "Saving selection" : view.disabledReason },
    ...(view.annotationEnabled ? [{ id: "annotation", label: "Add annotation", icon: MessageSquarePlus, disabled: !view.annotationReady, reason: view.disabledReason }] : []),
    { id: "open-review", label: `Open in ${view.editorName} (review worktree)`, icon: Code2, disabled: !view.canCopy || !view.reviewEditorUrl, reason: !view.reviewEditorUrl ? view.reviewEditorReason : view.busy ? "Saving selection" : view.disabledReason, href: view.reviewEditorUrl },
    { id: "copy", label: "Copy review link", icon: Clipboard, disabled: !view.canCopy, reason: view.disabledReason },
    { id: "open-live", label: `Open in ${view.editorName} (live checkout)`, icon: Monitor, disabled: !view.canCopy || !view.liveEditorUrl, reason: !view.liveEditorUrl ? view.liveEditorReason : view.busy ? "Saving selection" : view.disabledReason, href: view.liveEditorUrl },
    { id: "deferred", label: "Defer selection", icon: Clock, disabled: !view.ready, reason: view.disabledReason },
    { id: "pending", label: "Return to pending", icon: RotateCcw, disabled: !view.ready, reason: view.disabledReason },
  ];
  const byId = Object.fromEntries(actions.map((action) => [action.id, action]));
  const pinnedActions = pinned.map((id) => byId[id]).filter(Boolean);
  const moreActions = actions.filter((action) => !pinned.includes(action.id));
  async function saveAnchor(fraction) {
    setRepositionSaving(true);
    setRepositionError("");
    try { await onSaveAnchor(fraction); setReposition(null); }
    catch (error) { setRepositionError(error?.message || "Could not save toolbar position."); }
    finally { setRepositionSaving(false); }
  }
  function moveTo(center) {
    const viewport = window.visualViewport;
    setReposition(toolbarFractionAt(center, barRef.current?.getBoundingClientRect().width || 0, window.innerWidth,
      viewport?.offsetLeft ?? 0, (viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth)));
  }
  function runAction(action, event) {
    if (action.id === "open-review" || action.id === "open-live") {
      if (onAction(action.id, interaction.current ?? scopeRef.current) !== true) event.preventDefault();
    } else activate(action.id);
  }
  return (
    <TooltipProvider delay={500} timeout={0}>
      <span className="sr-only" role="status" aria-live="polite">{busy && active ? "Saving selection" : ""}</span>
      {reposition !== null && <div className="floating-center-guide" aria-hidden="true" />}
      <div
        ref={(node) => { barRef.current = node; entryRef.current = interactive ? node : null; }}
        className={`floating-selection ${placement?.mode || "measuring"}${revealed && active ? " is-visible" : ""}${busy && active ? " is-busy" : ""}`}
        style={placement?.mode === "anchored" || placement?.mode === "edge"
          ? { position: placement.fixed ? "fixed" : undefined, left: placement.left, top: placement.top, maxWidth: placement.maxWidth, maxHeight: placement.maxHeight }
          : placement?.edge === "top" ? { top: placement.top, bottom: "auto", maxHeight: placement.maxHeight }
          : placement?.maxHeight !== undefined ? { maxHeight: placement.maxHeight } : undefined}
        role="toolbar"
        aria-busy={busy && active ? true : undefined}
        aria-hidden={!interactive || undefined}
        inert={!interactive || undefined}
        aria-label={`Selection actions: ${view.scope}, ${view.count}`}
        onPointerDownCapture={() => { freezePointer.current = true; interaction.current = scopeRef.current; }}
        onFocusCapture={() => { if (!freezePointer.current) interaction.current = scopeRef.current; }}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            schedule();
          }
        }}
        onKeyDownCapture={handleKeyDown}
      >
        {reposition !== null && <div className="floating-reposition">
          <button type="button" className="floating-drag-handle" aria-label="Move toolbar horizontally" aria-valuetext={`${Math.round(reposition * 100)}%`} disabled={repositionSaving}
            onPointerDown={event=>{event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setDragging(true); drag.current={pointer:event.pointerId, start:event.clientX, center:barRef.current.getBoundingClientRect().left+barRef.current.getBoundingClientRect().width/2};}}
            onPointerMove={event=>{if(drag.current?.pointer===event.pointerId)moveTo(drag.current.center+event.clientX-drag.current.start);}}
            onPointerUp={()=>{drag.current=null;setDragging(false);}} onPointerCancel={()=>{drag.current=null;setDragging(false);}} onLostPointerCapture={()=>{drag.current=null;setDragging(false);}}
            onKeyDown={event=>{if(event.key==="ArrowLeft" || event.key==="ArrowRight"){event.preventDefault();moveTo(reposition*window.innerWidth+(event.key==="ArrowLeft"?-20:20));}}}><GripHorizontal size={16}/> Drag to reposition</button>
          <Button size="sm" variant="outline" disabled={repositionSaving || dragging} onClick={()=>{setReposition(null);setRepositionError("");}}>Cancel</Button>
          <Button size="sm" disabled={repositionSaving || dragging} onClick={()=>saveAnchor(reposition)}>Save</Button>
        </div>}
        {repositionError && <p className="floating-reposition-error" role="alert">{repositionError}</p>}
        <div className="floating-main" inert={reposition !== null || undefined} aria-hidden={reposition !== null || undefined}>
          <div className="floating-scope" aria-live="polite">
            <strong>{view.scope}</strong>
            <span>{view.count}</span>
          </div>
          <div className="floating-buttons">
          {pinnedActions.map((action) => <IconAction key={action.id} primary={action.id === "human"}
            label={action.disabled && action.reason ? `${action.label}: ${action.reason}` : action.label}
            icon={action.icon} disabled={action.disabled} href={action.disabled ? undefined : action.href}
            onClick={(event) => runAction(action, event)} />)}
          <DropdownMenu
            open={menuOpen}
            onOpenChange={(open) => {
              freezeMenu.current = open;
              setMenuOpen(open);
              if (open && !freezePointer.current) interaction.current = scopeRef.current;
              else if (!open) schedule();
            }}
          >
            <Tooltip>
              <TooltipTrigger render={<DropdownMenuTrigger render={<Button ref={moreButtonRef} type="button" variant="ghost" size="icon-sm" aria-label="More selection actions" disabled={view.busy} />} />}>
                <MoreHorizontal size={16} aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent>More selection actions</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              {moreActions.map((action) => <DropdownMenuItem key={action.id} disabled={action.disabled}
                className="toolbar-menu-action" render={action.href && !action.disabled ? <a href={action.href} /> : undefined}
                onClick={(event) => runAction(action, event)}>
                <action.icon size={16} aria-hidden="true" /><span>{action.label}
                {action.disabled && action.reason && <span className="editor-menu-reason">{action.reason}</span>}</span>
              </DropdownMenuItem>)}
              <DropdownMenuItem disabled={repositionSaving || busy} onClick={() => {setReposition(anchorFraction);setRepositionError("");}}><GripHorizontal size={16} aria-hidden="true" />Reposition toolbar…</DropdownMenuItem>
              <DropdownMenuItem disabled={repositionSaving || busy} onClick={() => saveAnchor(0.5)}><RotateCcw size={16} aria-hidden="true" />Reset toolbar to center</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setCustomizeOpen(true)}><SlidersHorizontal size={16} aria-hidden="true" /> Customize toolbar…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
            <IconAction label="Clear selection" icon={X} disabled={view.busy} onClick={onClear} />
          </div>
        </div>
        {composer}
        <div className="floating-return-slot">
          <button
            ref={returnButtonRef}
            type="button"
            className={`floating-return${offscreen ? " is-available" : ""}`}
            aria-hidden={!offscreen || undefined}
            tabIndex={offscreen ? 0 : -1}
            disabled={!offscreen || !interactive}
            onClick={onReturn}
          >Return to selection</button>
        </div>
      </div>
      <ToolbarCustomization finalFocus={moreButtonRef} open={customizeOpen} onOpenChange={setCustomizeOpen} pinned={pinned} actions={actions}
        onSave={onSavePinned} />
    </TooltipProvider>
  );
}
