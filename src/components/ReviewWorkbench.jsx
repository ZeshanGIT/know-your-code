import {useRustSyntax} from './use-rust-syntax.js';
import { newClientUuid, annotationSelectionValid } from "./annotation-helpers.js";
import { FocusDialog, AnnotationComposer, AnnotationList, ReviewSettings, AnnotationMarkdown } from "./AnnotationSurfaces.jsx";
import { pendingMarkMessage, pendingMarkOptions, reviewSelection } from "./review-selection.js";
import { editorUrl, editorCollision, sourceLines } from "./editor-targets.js";
import { contextNeighbors } from "./context-navigation.js";
import FileFinder from "./FileFinder.jsx";
import FloatingSelectionActions from "./FloatingSelectionActions.jsx";
import { annotationFileLanguage } from "./annotation-code.js";
import { selectionEditorLine, selectionIdentity } from "./selection-placement.js";
import { displayFilePath } from "./file-finder.js";
import { Copy, Search } from "lucide-react";
import { bannerReport, dismissReport, reportDismissed, restoreReport } from "./report-policy.js";
import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { highlightFileLines } from "./highlight-lines.js";
import { buildFileTree } from "./file-tree.js";
import { parseReviewLink, createReviewLink, storedHighlightLink, storedHighlightTargets } from "./review-links.js";
import { selectLine } from "./selection.js";
import { rustBraceMatches } from "./rust-braces.js";
import { filterUnits, groupUnits } from "./signature-view.js";
import { selectSignatures } from "./signature-selection.js";
import { reviewPace } from "./review-pace.js";
import "../styles/global.css";
import "./workbench.css";
import {
  SignatureList,
  ReviewModeToggle,
  ViewMenu,
  reviewLabel,
} from "./workbench-views.jsx";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "./ui/dropdown-menu";
import { FileNavigator } from "./workbench-panels.jsx";
import { Sheet, SheetContent, SheetTitle } from "./ui/sheet";


function getFullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}
function BraceHelper({match, scrollerRef, disabled, onGo, onSelect}) {
  const ref = useRef(null);
  const [placement, setPlacement] = useState(null);
  useLayoutEffect(() => {
    const helper = ref.current, row = helper?.parentElement, scroller = scrollerRef.current;
    const code = row?.querySelector(".line code");
    if (!helper || !row || !scroller || !code) return;
    function measure() {
      const viewport = scroller.getBoundingClientRect(), rowRect = row.getBoundingClientRect();
      const codeRect = code.getBoundingClientRect(), width = helper.getBoundingClientRect().width;
      const afterCode = codeRect.right + 12;
      const fits = afterCode >= viewport.left + 4 && afterCode + width <= viewport.right - 8;
      const left = fits ? afterCode - rowRect.left : Math.max(viewport.left + 60, Math.min(afterCode, viewport.right - width - 8)) - rowRect.left;
      setPlacement(previous => previous?.left === left && previous?.below === !fits ? previous : {left, below: !fits});
    }
    const observer = new ResizeObserver(measure);
    observer.observe(scroller); observer.observe(code); observer.observe(helper);
    scroller.addEventListener("scroll", measure, {passive:true});
    measure();
    return () => { observer.disconnect(); scroller.removeEventListener("scroll", measure); };
  }, [scrollerRef, match]);
  return <div ref={ref} className="brace-helper" role="group" title={`Opening brace at column ${match.column}`} aria-label={`Opening brace at column ${match.column}`} style={{left:placement?.left ?? 0, top:placement?.below ? "100%" : 0, visibility:placement ? "visible" : "hidden"}}>
    <span>Closes at {match.end}</span><span aria-hidden="true">·</span>
    <button type="button" disabled={disabled} onClick={onGo}>Go ↓</button><span aria-hidden="true">·</span>
    <button type="button" disabled={disabled} onClick={onSelect}>Select block</button>
  </div>;
}
export default function ReviewWorkbench({ project=null, serviceId=null, configDigest=null, sourceLabels={}, transport=null, storagePrefix="review-tracker", navigation=null, editorProfile=null, onEditorTargets=null, onDraftDirty=null, onDraftBusy=null, onPreferencesSave=null, preferencesSaving=false }) {
  const api = transport;
  const relativePath = value => value;
  const [state, setState] = useState({
      baseline: null,
      files: [],
      development: null,
    }),
    [path, setPath] = useState(""),
    [file, setFile] = useState(null),
    [start, setStart] = useState(""),
    [end, setEnd] = useState(""),
    [actor, setActor] = useState(() => project?.ui?.reviewer ?? project?.reviewer ?? ""),
    [note, setNote] = useState(""),
    [error, setError] = useState(""),
    [reviewBusy, setBusy] = useState(false),
    [filter, setFilter] = useState(""),
    [showPrevious, setShowPrevious] = useState(false),
    [focusMode, setFocusMode] = useState(() => !(project?.ui?.overview_visible ?? false)),
    [theme, setTheme] = useState(() => project?.ui?.theme ?? "light"),
    [cursorSnapshot, setCursorSnapshot] = useState(null),
    [linkHighlight, setLinkHighlight] = useState(null),
    [storedEvidence, setStoredEvidence] = useState(null),
    [dismissedReports, setDismissedReports] = useState(() => new Set()),
    [showHighlightPreview, setShowHighlightPreview] = useState(true),
    [copyMessage, setCopyMessage] = useState(""),
    [highlightIndex, setHighlightIndex] = useState(0),
    [showFiles, setShowFiles] = useState(() => window.innerWidth > 800 && (project?.ui?.files_visible ?? true)),
    [highlightsOpen, setHighlightsOpen] = useState(true),
    [rangeJump, setRangeJump] = useState(null),
    [comments] = useState(() => {
      try {
        const value = JSON.parse(
          localStorage.getItem(`${storagePrefix}-comments`) || "[]",
        );
        return Array.isArray(value) ? value : [];
      } catch {
        return [];
      }
    }),
    [sidebarWidth, setSidebarWidth] = useState(() => project?.ui?.file_sidebar_width ?? 270),
    [isFullscreen, setIsFullscreen] = useState(() =>
      Boolean(getFullscreenElement()),
    );
  const busy=reviewBusy||preferencesSaving;
  const [reviewMode, setReviewMode] = useState(() => project?.ui?.review_mode ?? "lines"),
    [sigVis, setSigVis] = useState(() => project?.ui?.signature_visibility ?? "all"),
    [groupVis, setGroupVis] = useState(() => project?.ui?.group_by_visibility ?? false),
    [selectedOrds, setSelectedOrds] = useState([]),
    [signatureAnchor, setSignatureAnchor] = useState(null),
    [openBodies, setOpenBodies] = useState({}),
    [multiSelect, setMultiSelect] = useState(false),
    [confirmation, setConfirmation] = useState(null);
  const editorRef = useRef(null), selectionBarRef = useRef(null), currentSelectionRef = useRef(null);
  const [selectionAnchor,setSelectionAnchor] = useState(null);
  const [selectionGesture,setSelectionGesture] = useState(false);
  const [braceFlash,setBraceFlash] = useState(null);
  const braceTimer = useRef(null);
  useEffect(() => () => clearTimeout(braceTimer.current), []);
  const gestureRef = useRef(false);
  const workspaceRef = useRef(null),
    codeRef = useRef(null),
    pendingViewport = useRef(null),
    fileRequest = useRef(0),
    mutationLock = useRef(false),
    baselineRef = useRef(null),
    filesTriggerRef = useRef(null),
    detailsTriggerRef = useRef(null),
    lastHighlightScroll = useRef(null);
  const [isMobile, setIsMobile] = useState(
    () => window.matchMedia("(max-width: 800px)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia("(max-width: 800px)");
    const update = () => setIsMobile(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const [surface, setSurface] = useState(null);
  const [annotationEditDirty, setAnnotationEditDirty] = useState(false);
  const [annotationDraft, setAnnotationDraft] = useState(null);
  useEffect(()=>{function beforeUnload(event){if(annotationDraft?.comment.trim() || annotationEditDirty){event.preventDefault();event.returnValue="";}}window.addEventListener("beforeunload",beforeUnload);return()=>window.removeEventListener("beforeunload",beforeUnload);},[annotationDraft,annotationEditDirty]);
  useLayoutEffect(()=>{onDraftDirty?.(Boolean(annotationDraft || annotationEditDirty));},[annotationDraft,annotationEditDirty,onDraftDirty]);
  useLayoutEffect(()=>{onDraftBusy?.(Boolean(reviewBusy));},[reviewBusy,onDraftBusy]);
  const [finderOpen,setFinderOpen]=useState(false);
  const finderTriggerRef=useRef(null),finderReturnRef=useRef(null);
  function showFinder(){finderReturnRef.current=document.activeElement;setFinderOpen(true);}
  useEffect(()=>{function shortcut(event){if(event.key.toLowerCase()!=='p'||event.shiftKey||event.altKey||event.metaKey===event.ctrlKey)return;event.preventDefault();if(!finderOpen&&!document.querySelector('[role="dialog"],[role="alertdialog"]'))showFinder();}window.addEventListener('keydown',shortcut);return()=>window.removeEventListener('keydown',shortcut);},[finderOpen]);
  const [loading, setLoading] = useState(false),
    [fileScope, setFileScope] = useState(null),
    [needsReload, setNeedsReload] = useState(false);
  function changeMode(mode) {
    if (mutationLock.current || loading) return;
    clearSignatures();
    setReviewMode(mode);
  }
  function readLastPosition() {
    try {
      return JSON.parse(
        localStorage.getItem(`${storagePrefix}-last-position`) || "null",
      );
    } catch {
      return null;
    }
  }
  function savePosition(
    element,
    currentPath = path,
    baseline = state.baseline?.id,
  ) {
    if (element && currentPath && baseline)
      localStorage.setItem(
        `${storagePrefix}-last-position`,
        JSON.stringify({
          baseline,
          path: currentPath,
          top: element.scrollTop,
          left: element.scrollLeft,
        }),
      );
  }
  useLayoutEffect(() => {
    if (!file || !path || !state.baseline) return;
    const scroller =
      reviewMode === "signatures"
        ? workspaceRef.current?.querySelector(".sig-list")
        : codeRef.current;
    if (!scroller) return;
    if (pendingViewport.current) {
      scroller.scrollTop = pendingViewport.current.top;
      scroller.scrollLeft = pendingViewport.current.left;
      pendingViewport.current = null;
    }
    if (reviewMode === "lines") savePosition(scroller);
  }, [path, file, reviewMode, state.baseline?.id]);
  function resizeSidebar(width) {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const reserve = 370;
    const maximum = Math.max(
      180,
      Math.min(600, workspace.clientWidth - reserve),
    );
    setSidebarWidth(Math.max(180, Math.min(maximum, Math.round(width))));
  }
  const latestUi=useRef(project?.ui || {}), previousUi=useRef(project?.ui || {}), actorEditing=useRef(false);
  latestUi.current=project?.ui || {};
  useEffect(()=>{
    const ui=project?.ui || {}, previous=previousUi.current;
    if(ui.theme!==previous.theme)setTheme(ui.theme ?? 'light');
    if(ui.overview_visible!==previous.overview_visible)setFocusMode(!(ui.overview_visible ?? false));
    if(ui.files_visible!==previous.files_visible && !isMobile)setShowFiles(ui.files_visible ?? true);
    if(ui.file_sidebar_width!==previous.file_sidebar_width)setSidebarWidth(ui.file_sidebar_width ?? 270);
    if(ui.review_mode!==previous.review_mode)setReviewMode(ui.review_mode ?? 'lines');
    if(ui.signature_visibility!==previous.signature_visibility)setSigVis(ui.signature_visibility ?? 'all');
    if(ui.group_by_visibility!==previous.group_by_visibility)setGroupVis(ui.group_by_visibility ?? false);
    if(ui.reviewer!==previous.reviewer && !actorEditing.current)setActor(ui.reviewer ?? '');
    previousUi.current=ui;
  },[project?.ui,isMobile]);
  function saveUI(patch) { if (onPreferencesSave) onPreferencesSave(patch).catch(e => {
    const ui=latestUi.current;
    if ('reviewer' in patch && !actorEditing.current) setActor(ui.reviewer ?? '');
    if ('theme' in patch) setTheme(ui.theme ?? 'light');
    if ('overview_visible' in patch) setFocusMode(!(ui.overview_visible ?? false));
    if ('files_visible' in patch) setShowFiles(ui.files_visible ?? true);
    if ('file_sidebar_width' in patch) setSidebarWidth(ui.file_sidebar_width ?? 270);
    if ('review_mode' in patch) setReviewMode(ui.review_mode ?? 'lines');
    if ('signature_visibility' in patch) setSigVis(ui.signature_visibility ?? 'all');
    if ('group_by_visibility' in patch) setGroupVis(ui.group_by_visibility ?? false);
    setError(e.message);
  }); }
  const resizeTimer = useRef(null);
  function persistSidebar(width) { clearTimeout(resizeTimer.current); resizeTimer.current=setTimeout(()=>saveUI({file_sidebar_width:width}),300); }
  useEffect(()=>()=>clearTimeout(resizeTimer.current),[]);
  async function refresh(owner = null, preserveIncomingLink = false) {
    const s = await api("status");
    if (owner !== null && owner !== fileRequest.current) return null;
    if (
      baselineRef.current !== null &&
      baselineRef.current !== s.baseline?.id
    ) {
      if (preserveIncomingLink) setLinkHighlight(null);
      else clearHighlight();
      setRangeJump(null);
      setCursorSnapshot(null);
      pendingViewport.current = null;
      clearSignatures();
      setFile(null);
      setFileScope(null);
    }
    baselineRef.current = s.baseline?.id ?? null;
    setState(s);
    return s;
  }
  async function open(p, s = state.baseline, internal = false, prefetched = null) {
    if (!s || (mutationLock.current && !internal)) return false;
    const request = ++fileRequest.current;
    const sameScope =
      internal && fileScope?.path === p && fileScope?.baseline === s.id;
    if (sameScope) {
      const scroller =
        reviewMode === "signatures"
          ? workspaceRef.current?.querySelector(".sig-list")
          : codeRef.current;
      if (scroller)
        pendingViewport.current = {
          top: scroller.scrollTop,
          left: scroller.scrollLeft,
        };
    } else pendingViewport.current = { top: 0, left: 0 };
    setPath(p);
    if (!sameScope) {
      setFile(null);
      setFileScope(null);
      clearSignatures();
    }
    setLoading(true);
    if (!sameScope) {
      setShowPrevious(false);
      setOpenBodies({});
    }
    try {
      const data = prefetched || await api("file", { baseline: s.id, path: p });
      if (request !== fileRequest.current) return false;
      setFile(data);
      setFileScope({ path: p, baseline: s.id });
      return true;
    } catch (e) {
      if (request !== fileRequest.current) return false;
      throw e;
    } finally {
      if (request === fileRequest.current) setLoading(false);
    }
  }
  useLayoutEffect(() => {
    if (isMobile) return;
    function clampPanes() {
      const width = workspaceRef.current?.clientWidth || window.innerWidth;
      const budget = Math.max(0, width - 372);
      const left = Math.max(180, Math.min(sidebarWidth, budget));
      if (showFiles && Math.round(left) !== sidebarWidth) setSidebarWidth(Math.round(left));
    }
    clampPanes();
    window.addEventListener("resize", clampPanes);
    return () => window.removeEventListener("resize", clampPanes);
  }, [isMobile, showFiles, sidebarWidth]);
  function startSelectionGesture(event) {
    if (busy || loading || mutationLock.current) return;
    if (!event.target?.closest?.('.line,.sig-select')) return;
    gestureRef.current = true;
    setSelectionGesture(true);
  }
  function hasReaderTextSelection() {
    const selection = window.getSelection();
    return Boolean(selection && !selection.isCollapsed && editorRef.current &&
      (editorRef.current.contains(selection.anchorNode) || editorRef.current.contains(selection.focusNode)));
  }
  useEffect(() => {
    function finishGesture() {
      if (!gestureRef.current) return;
      gestureRef.current = false;
      requestAnimationFrame(() => setSelectionGesture(false));
    }
    window.addEventListener('pointerup',finishGesture);
    window.addEventListener('pointercancel',finishGesture);
    window.addEventListener('blur',finishGesture);
    return () => {window.removeEventListener('pointerup',finishGesture);window.removeEventListener('pointercancel',finishGesture);window.removeEventListener('blur',finishGesture);};
  }, []);
  function clearSignatures() {
    setSelectedOrds([]);
    setSignatureAnchor(null);
    setSelectionAnchor(null);
    setStart("");
    setEnd("");
  }
  function displayedSignatureOrder() {
    const shown = filterUnits(file?.units || [], sigVis);
    return (
      groupVis ? groupUnits(shown).flatMap((group) => group.units) : shown
    )
      .filter((unit) => unit.lines?.some((n) => file?.eligible.includes(n)))
      .map((unit) => unit.ord);
  }
  function selectSignature(event, unit) {
    if (busy || loading || hasReaderTextSelection() || !unit.lines?.some((n) => file?.eligible.includes(n)))
      return;
    const next = selectSignatures(
      { selected: selectedOrds, anchor: signatureAnchor },
      unit.ord,
      displayedSignatureOrder(),
      {
        toggle: event.metaKey || event.ctrlKey || multiSelect,
        range: event.shiftKey,
      },
    );
    setSelectedOrds(next.selected);
    setSignatureAnchor(next.anchor);
    setSelectionAnchor({mode:"signatures",value:unit.ord});
    setStart("");
    setEnd("");
    setError("");
  }
  useEffect(() => {
    const visible = new Set(displayedSignatureOrder());
    setSelectedOrds((previous) => {
      const next = previous.filter((ord) => visible.has(ord));
      return next.length === previous.length ? previous : next;
    });
    setSignatureAnchor((previous) =>
      previous != null && visible.has(previous) ? previous : null,
    );
  }, [file, sigVis, groupVis]);
  function sourceAnchor() {
    if (selectionAnchor?.mode === "signatures" && selectedOrds.includes(selectionAnchor.value))
      return document.getElementById(`signature-unit-${selectionAnchor.value}`);
    if (reviewMode === "signatures" && selectedOrds.length)
      return document.getElementById(`signature-unit-${selectedOrds[selectedOrds.length-1]}`);
    const line = selectionAnchor?.mode === "lines" && Number(start) <= selectionAnchor.value && selectionAnchor.value <= Number(end || start)
      ? selectionAnchor.value : Number(end || start);
    return line ? document.getElementById(`source-line-${line}`) : null;
  }
  function returnToSelection() {
    const node=sourceAnchor();
    node?.scrollIntoView({block:"center",inline:"nearest"});
    node?.focus({preventScroll:true});
  }
  function clearSelectionWithFocus() {
    if(annotationDraft){if(annotationDraft.comment.trim()&&!window.confirm("Discard this annotation draft?"))return;setAnnotationDraft(null);}
    returnToSelection();
    clearSignatures();
  }
  useEffect(() => {
    function onKey(event) {
      if(event.defaultPrevented || mutationLock.current)return;
      const target=event.target;
      const editing=target?.closest?.('input,textarea,select,[contenteditable="true"]');
      const popup=target?.closest?.('[role="menu"],[role="dialog"],[role="alertdialog"]') || document.querySelector('[role="menu"],[role="dialog"],[role="alertdialog"]');
      if(event.key === "Escape" && !editing && !popup && (reviewMode === "signatures" ? selectedOrds.length > 0 : start !== "" || end !== "")) {
        event.preventDefault();clearSelectionWithFocus();
      }
      if(event.key === "Tab" && !event.shiftKey && target?.matches?.('.line[aria-pressed="true"],.sig-select[aria-pressed="true"]') && selectionBarRef.current) {
        const control=selectionBarRef.current.querySelector('button:not([disabled]), a[href]');
        if(control){event.preventDefault();control.focus();}
      }
    }
    window.addEventListener("keydown",onKey);
    return()=>window.removeEventListener("keydown",onKey);
  },[isMobile,showFiles,selectionAnchor,selectedOrds,start,end,reviewMode]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);
  useEffect(() => {
    const sync = () => setIsFullscreen(Boolean(getFullscreenElement()));
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.removeEventListener("webkitfullscreenchange", sync);
    };
  }, []);
  async function toggleFullscreen() {
    setError("");
    try {
      if (getFullscreenElement()) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) await exit.call(document);
        return;
      }
      const root = document.documentElement;
      const enter = root.requestFullscreen || root.webkitRequestFullscreen;
      if (!enter) throw Error("Full screen is not supported by this browser.");
      if (root.requestFullscreen) {
        try {
          await root.requestFullscreen({ navigationUI: "hide" });
        } catch {
          await root.requestFullscreen();
        }
      } else {
        await enter.call(root);
      }
    } catch (e) {
      setError(e?.message || "Could not toggle full screen.");
    }
  }
  useEffect(() => {
    let active = true;
    async function loadLink() {
      if (mutationLock.current) return;
      const request = ++fileRequest.current;
      setFile(null);
      setFileScope(null);
      setLoading(true);
      clearSignatures();
      try {
        let link = parseReviewLink(window.location.search);
        const storedId = new URLSearchParams(window.location.search).get("highlight");
        const s = await refresh(request, true);
        if (!active || !s || request !== fileRequest.current) return;
        if(storedId) {
          if(!project)throw Error("Stored highlights require a configured project.");
          const query=new URLSearchParams(window.location.search);
          if(query.get('project')!==project.id||query.get('ledger')!==project.ledger_id)throw Error('This highlight link belongs to a different project or ledger.');
          const record=await api('highlight',{id:storedId});
          if(!active||request!==fileRequest.current)return;
          setStoredEvidence(record);
          link=storedHighlightTargets(record,project,s.baseline);
          if(!link.targets.length){setLinkHighlight(null);setCopyMessage('This report has no current-line highlights. See its preserved evidence below.');return;}
        } else setStoredEvidence(null);
        if (!link) {
          setLinkHighlight(null);
          const saved = readLastPosition();
          if (
            s.baseline &&
            saved?.baseline === s.baseline.id &&
            s.files.some((f) => f.path === saved.path)
          ) {
            const data = await api("file", {
              baseline: s.baseline.id,
              path: saved.path,
            });
            if (active && request === fileRequest.current) {
              pendingViewport.current = {
                top: Math.max(0, Number(saved.top) || 0),
                left: Math.max(0, Number(saved.left) || 0),
              };
              setPath(saved.path);
              setFile(data);
              setFileScope({ path: saved.path, baseline: s.baseline.id });
            }
          }
          return;
        }
        if (!s.baseline || link.baseline !== s.baseline.id)
          throw Error(
            "This link refers to a different baseline. Advancing can change line locations; request a fresh link.",
          );
        const query=new URLSearchParams(window.location.search);
        if(project && query.has("project") && (query.get("ledger")!==project.ledger_id || (query.has("commit") && query.get("commit")!==s.baseline.commit_id)))
          throw Error("This review link belongs to a different ledger or snapshot.");
        const paths = [...new Set(link.targets.map((t) => t.file))];
        if (paths.some((p) => !s.files.some((f) => f.path === p)))
          throw Error("A linked file is not in the current baseline.");
        const entries = await Promise.all(
          paths.map(async (p) => [
            p,
            await api("file", { baseline: s.baseline.id, path: p }),
          ]),
        );
        const data = new Map(entries);
        if (
          link.targets.some(
            (t) => t.end > (data.get(t.file).line_count ?? sourceLines(data.get(t.file).content).length),
          )
        )
          throw Error("A linked range is outside its file.");
        if (active && request === fileRequest.current) {
          pendingViewport.current = { top: 0, left: 0 };
          setPath(link.targets[0].file);
          setFile(data.get(link.targets[0].file));
          setFileScope({ path: link.targets[0].file, baseline: s.baseline.id });
          setStart("");
          setEnd("");
          setHighlightIndex(0);
          setLinkHighlight(link);
          setReviewMode("lines");
          setShowHighlightPreview(true);
          setError("");
        }
      } catch (e) {
        if (active && request === fileRequest.current) {
          setLinkHighlight(null);
          setError(e.message);
        }
      } finally {
        if (active && request === fileRequest.current) setLoading(false);
      }
    }
    loadLink();
    window.addEventListener("popstate", loadLink);
    return () => {
      active = false;
      window.removeEventListener("popstate", loadLink);
    };
  }, []);
  useEffect(() => {
    let active = true;
    setCursorSnapshot(null);
    if (path && file && state.baseline) {
      const baseline = state.baseline.id,
        request = fileRequest.current;
      api("materialize", { baseline, path }, true)
        .then((result) => {
          if (
            active &&
            request === fileRequest.current &&
            baselineRef.current === baseline
          )
            {setCursorSnapshot({ baseline, path, materialized: result.path, target: result });setCopyMessage(value=>value.startsWith("Baseline editor target unavailable:")?"":value);}
        })
        .catch((e) => {
          if (
            active &&
            request === fileRequest.current &&
            baselineRef.current === baseline
          )
            setCopyMessage(`Baseline editor target unavailable: ${e.message}`);
        });
    }
    return () => {
      active = false;
    };
  }, [path, file?.content, state.baseline?.id, configDigest]);
  useEffect(() => {
    const target = linkHighlight?.targets[highlightIndex];
    if (!target || target.file !== path) {
      lastHighlightScroll.current = null;
      return;
    }
    if (!file) return;
    const last = lastHighlightScroll.current;
    if (
      last?.link === linkHighlight &&
      last.index === highlightIndex &&
      last.path === path
    )
      return;
    const timer = setTimeout(() => {
      const line = document.getElementById(`source-line-${target.start}`);
      if (line) {
        line.scrollIntoView({ block: "center", inline: "nearest" });
        lastHighlightScroll.current = {
          link: linkHighlight,
          index: highlightIndex,
          path,
        };
      }
    }, 50);
    return () => clearTimeout(timer);
  }, [linkHighlight, highlightIndex, path, file?.content]);
  async function jumpToRange(entry) {
    const entryBaseline = project ? entry.baseline : entry.baseline ?? entry.snapshot;
    if (!state.baseline || entryBaseline !== state.baseline.id) {
      setError(
        "This range belongs to an older baseline. Its line numbers may no longer match the current code.",
      );
      return;
    }
    try {
      if (!(await open(entry.path))) return;
      changeMode("lines");
      setStart(String(entry.start));
      setEnd(String(entry.end));
      setSelectionAnchor({mode:"lines",value:entry.start});
      setRangeJump({ line: entry.start, id: makeId() });
      setError("");
    } catch (e) {
      setError(e.message);
    }
  }
  useEffect(() => {
    if (rangeJump) {
      const timer = setTimeout(
        () =>
          document
            .getElementById(`source-line-${rangeJump.line}`)
            ?.scrollIntoView({ block: "center", inline: "nearest" }),
        50,
      );
      return () => clearTimeout(timer);
    }
  }, [rangeJump]);
  async function moveHighlight(index) {
    const target = linkHighlight.targets[index];
    if (!target) return;
    try {
      if (target.file !== path && !(await open(target.file))) return;
      changeMode("lines");
      setHighlightIndex(index);
      setRangeJump({ line: target.start, id: makeId() });
      setTimeout(
        () =>
          document
            .getElementById(`highlight-card-${index}`)
            ?.scrollIntoView({ block: "nearest" }),
        50,
      );
    } catch (e) {
      setError(e.message);
    }
  }
  function makeId() {
    return (
      globalThis.crypto?.randomUUID?.() ??
      `${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
  }
  async function copy(text, message) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const element = document.createElement("textarea");
        element.value = text;
        element.style.cssText = "position:fixed;left:-9999px;top:0";
        document.body.appendChild(element);
        try {
          element.select();
          if (!document.execCommand("copy")) throw Error("Copy failed");
        } finally {
          element.remove();
        }
      }
      setCopyMessage(message);
    } catch {
      setError(
        "Could not copy to clipboard. Check browser clipboard permissions.",
      );
    }
  }
  async function copyStoredLink(highlights) {
    if(!project || mutationLock.current || loading || needsReload)return;
    mutationLock.current=true;setBusy(true);setError('');
    try {
      if(!highlights.length)throw Error('Select at least one range.');
      const result=await api('highlight_create',{baseline:state.baseline.id,revision:state.baseline.revision,highlights,operation_id:newClientUuid()},true);
      await copy(storedHighlightLink(window.location.href,project.id,project.ledger_id,result.id || result.highlight_id),'Copied saved review link');
    }catch(e){setError(e.message);}finally{mutationLock.current=false;setBusy(false);}
  }
  function clearHighlight() {
    setLinkHighlight(null);
    const url = new URL(window.location.href);
    url.searchParams.delete("file");
    url.searchParams.delete("lines");
    url.searchParams.delete("note");
    url.searchParams.delete("baseline");
    url.searchParams.delete("highlight");
    setStoredEvidence(null);
    window.history.replaceState(null, "", url);
  }
  async function reloadReview() {
    if (mutationLock.current || loading) return;
    mutationLock.current = true;
    const request = ++fileRequest.current;
    setBusy(true);
    setError("");
    try {
      const updated = await refresh(request);
      if (!updated) return;
      if (
        path &&
        updated.baseline &&
        updated.files.some((f) => f.path === path)
      )
        await open(path, updated.baseline, true);
      else {
        ++fileRequest.current;
        setFile(null);
        setFileScope(null);
        setPath("");
      }
      setNeedsReload(false);
    } catch (e) {
      setNeedsReload(true);
      setError(`Could not reload review state: ${e.message}`);
    } finally {
      mutationLock.current = false;
      setBusy(false);
    }
  }
  async function mutate(action, body, success) {
    if(annotationDraft){setError("Save or cancel the open annotation before changing review state.");return;}
    if (mutationLock.current || loading || needsReload) return;
    mutationLock.current = true;
    setBusy(true);
    setError("");
    let saved = false;
    try {
      const result = await api(action, body, true);
      saved = true;
      setCopyMessage(success(result));
      if(action==='advance' && result.highlight_id)setStoredEvidence({id:result.highlight_id,advance_result:true});
      if (action === "advance" && linkHighlight) clearHighlight();
      const updated = await refresh();
      if (
        path &&
        updated.baseline &&
        updated.files.some((f) => f.path === path)
      )
        await open(path, updated.baseline, true);
      else {
        ++fileRequest.current;
        setFile(null);
        setFileScope(null);
        setPath("");
      }
      if (action === "mark" || action === "stage_add") setNote("");
    } catch (e) {
      if (saved) {
        setNeedsReload(true);
        setError(`Saved. Reload review state before continuing: ${e.message}`);
      } else if (/changed; reload|baseline changed/i.test(e.message)) {
        setNeedsReload(true);
        setError(
          `${e.message} Reload review state, inspect the selection, and try again.`,
        );
      } else setError(e.message);
    } finally {
      mutationLock.current = false;
      setBusy(false);
    }
  }
  function requestBroad(action, body, scope, success) {
    if(annotationDraft){setError("Save or cancel the open annotation before changing review state.");return;}
    setConfirmation({
      action,
      body,
      scope,
      success,
      baseline: state.baseline?.id ?? null,
      revision: state.baseline?.revision ?? null,
      path: body.path ?? null,
      target: action === "advance" ? state.development?.commit_id : null,
      configDigest,
    });
  }
  async function confirmBroad() {
    const selected = confirmation;
    if (!selected || mutationLock.current) return;
    setConfirmation(null);
    if (
      (state.baseline?.id ?? null) !== selected.baseline ||
      (state.baseline?.revision ?? null) !== selected.revision ||
      (selected.path && selected.path !== path) ||
      (selected.body.actor !== undefined && selected.body.actor !== actor) ||
      (selected.body.note !== undefined && selected.body.note !== note) ||
      (selected.configDigest !== configDigest)
    ) {
      setError(
        "The review scope changed. Reopen the action and check it before continuing.",
      );
      return;
    }
    if (selected.action === "advance") {
      mutationLock.current = true;
      setBusy(true);
      try {
        const current = await api("status");
        if (
          (current.baseline?.id ?? null) !== selected.baseline ||
          (current.baseline?.revision ?? null) !== selected.revision ||
          current.development?.commit_id !== selected.target
        ) {
          setError(
            "The baseline or development tip changed. Reload, then reopen the action.",
          );
          setNeedsReload(true);
          return;
        }
      } catch (e) {
        setError(`Could not check the development tip: ${e.message}`);
        return;
      } finally {
        mutationLock.current = false;
        setBusy(false);
      }
    }
    mutate(selected.action, selected.body, selected.success);
  }
  async function advance() {
    if(project) {
      if(mutationLock.current || loading || needsReload) return;
      mutationLock.current=true; setBusy(true); setError("");
      try {
        const body={baseline:state.baseline?.id ?? null,revision:state.baseline?.revision ?? null,actor};
        const plan=await api("advance_preview",body,true);
        requestBroad("advance",{...body,plan_id:plan.plan_id},
          `Update this project's baseline to the confirmed repository commits: ${plan.targets.map(t=>`${t.source_id || t.id}: ${(t.commit_id || t.commit_oid || t.new || "").slice(0,12)}`).join(", ")}. ${plan.scope.files} files; ${plan.counts.carried} lines carried, ${plan.counts.reopened} reopened; ${plan.counts.added} files added, ${plan.counts.removed} removed. ${plan.skipped.length} entries skipped. ${plan.notices?.length || 0} parser notices.`,()=>"Project baseline updated");
      }catch(e){setError(e.message);}finally{mutationLock.current=false;setBusy(false);}
      return;
    }
    const body = state.baseline
      ? {
          baseline: state.baseline.id,
          revision: state.baseline.revision,
          actor,
        }
      : { actor };
    const from = state.baseline
      ? `Baseline ${state.baseline.id} (${state.baseline.commit_id.slice(0, 12)})`
      : "No baseline";
    const target =
      state.development?.tip?.slice?.(0, 12) ||
      state.development?.commit_id?.slice?.(0, 12) ||
      "the development tip";
    requestBroad(
      "advance",
      body,
      `${from} will advance to ${target}.`,
      () => "Baseline advanced",
    );
  }
  function checkContext() {
    if (
      !safeFile ||
      busy ||
      !state.files.some((item) => item.path === path && item.flag)
    )
      return;
    mutate(
      "context",
      {
        baseline: state.baseline.id,
        revision: state.baseline.revision,
        path,
        actor,
        note,
      },
      () => "Context marked checked",
    );
  }
  function stageAction(action, extra = {}) {
    if (action === "stage_commit") {
      const body = {
        baseline: state.baseline.id,
        revision: state.baseline.revision,
      };
      requestBroad(
        "stage_commit",
        body,
        `Mark ${currentStaged.length} staged ranges on baseline ${state.baseline.id} personally reviewed.`,
        (result) => `Marked ${result.lines} lines personally reviewed`,
      );
      return;
    }
    mutate(
      action,
      {
        baseline: state.baseline.id,
        revision: state.baseline.revision,
        ...extra,
      },
      (result) =>
        action === "stage_add"
          ? "Staged for later review; not reviewed yet"
          : action === "stage_commit"
            ? `Marked ${result.lines} lines personally reviewed`
            : "Staged range removed",
    );
  }
  function mark(kind, selectedStart = start, selectedEnd = end, units = null) {
    const body = {
      baseline: state.baseline.id,
      revision: state.baseline.revision,
      path,
      kind,
      actor,
      note,
      ...pendingMarkOptions(Boolean(project),kind),
    };
    if (units && units.length) body.units = units;
    else {
      body.start = selectedStart;
      body.end = selectedEnd;
    }
    mutate(
      "mark",
      body,
      (result) => kind === "pending" ? pendingMarkMessage(result)
        : `Marked ${result.marked} eligible lines ${kind === "human" ? "personally reviewed" : kind}`,
    );
  }
  const metricFiles =
    reviewMode === "signatures"
      ? state.files.map((f) => ({
          ...f,
          total: f.sig_total || 0,
          human: f.sig_human || 0,
          agent: f.sig_agent || 0,
          deferred: f.sig_deferred || 0,
        }))
      : state.files;
  const total = metricFiles.reduce((s, f) => s + f.total, 0),
    human = metricFiles.reduce((s, f) => s + f.human, 0),
    agent = metricFiles.reduce((s, f) => s + f.agent, 0),
    deferred = metricFiles.reduce((s, f) => s + f.deferred, 0);
  const metricNoun =
    reviewMode === "signatures" ? "signatures" : "eligible lines";
  const eligible = new Set(file?.eligible || []),
    lines = file ? sourceLines(file.content) : [];
  const syntaxVersion = useRustSyntax();
  const highlighted = useMemo(
    () => (file && (!project || file.language === "rust") ? highlightFileLines(file.content) : []),
    [file?.content, file?.language, syntaxVersion],
  );
  const braces = useMemo(
    () => file && (file.language === "rust" || (!project && path?.endsWith(".rs"))) ? rustBraceMatches(file.content) : new Map(),
    [file?.content, file?.language, Boolean(project), path],
  );
  useEffect(()=>{if(project && file && !file.units?.length && reviewMode==='signatures')changeMode('lines');},[file,reviewMode]);
  const tree = useMemo(
    () => buildFileTree(project ? metricFiles.map(f=>({...f,flag:false})) : metricFiles, filter,sourceLabels),
    [state.files, filter, reviewMode,sourceLabels],
  );
  const highlightFiles = new Set(
    linkHighlight?.targets.map((t) => t.file) || [],
  );
  const currentTarget = linkHighlight?.targets[highlightIndex];
  const staged = state.staged || [],
    currentStaged = staged.filter(
      (item) => item.baseline === state.baseline?.id,
    );
  const contextPaths = state.files
    .filter((item) => item.flag)
    .map((item) => item.path)
    .sort();
  const contextPosition = contextNeighbors(contextPaths, path);
  const contextNavigationReady =
    Boolean(state.baseline) && !busy && !loading && !needsReload && !state.needs_recovery;
  async function navigateContext(target) {
    if (!target || !contextNavigationReady) return;

    try {
      await open(target);
    } catch (e) {
      setError(e.message);
    }
  }
  function openContextChecks() {
    setSurface("context");
    if (!contextPaths.includes(path) && contextPaths.length)
      navigateContext(contextPaths[0]);
  }
  function checkAllContexts() {
    if (!contextNavigationReady || !contextPaths.length || !actor.trim())
      return;
    const paths = [...contextPaths];
    requestBroad(
      "context_all",
      {
        baseline: state.baseline.id,
        revision: state.baseline.revision,
        paths,
        actor,
        note,
      },
      `Mark context checked for ${paths.length} ${paths.length === 1 ? "file" : "files"} on baseline ${state.baseline.id}. This clears context flags only; review marks and staged ranges stay unchanged.`,
      (result) =>
        `Marked context checked for ${result.checked} ${result.checked === 1 ? "file" : "files"}`,
    );
  }
  const dev = state.development,
    canAdvance = Boolean(dev) && (!state.baseline || dev.ahead > 0 || (project && state.scope_pending)),
    baselineNotes = !state.baseline
      ? "Advance to the development tip to start."
      : [
          dev?.ahead > 0
            ? `Development tip is ${dev.ahead} commit${dev.ahead === 1 ? "" : "s"} ahead`
            : "",
          dev?.dirty ? "The three crates have uncommitted edits" : "",
          dev && dev.ref_matches === false
            ? "Review ref does not match this baseline"
            : "",
        ]
          .filter(Boolean)
          .join("; ") || "At the development tip.";
  const pace = reviewPace(state.files, state.activity || []);
  const signatureUnits = file?.units || [];
  const selection = reviewSelection({
    mode: reviewMode,
    start,
    end,
    units: signatureUnits,
    selected: selectedOrds,
    eligible: file?.eligible,
    lineCount: lines.length,
  });
  const safeFile = Boolean(
    file &&
      !loading &&
      !needsReload &&
      !state.needs_recovery &&
      fileScope?.path === path &&
      fileScope?.baseline === state.baseline?.id,
  );
  const braceMatch = safeFile && reviewMode === "lines" && start !== "" && Number(start) === Number(end) ? braces.get(Number(start)) : null;
  const selectionReady = safeFile && !busy && selection.valid && Boolean(actor.trim());
  const annotationReady = safeFile && !busy && Boolean(actor.trim()) && annotationSelectionValid({mode:reviewMode,start,end,lineCount:lines.length,signatureValid:selection.valid});
  const hasSelection = reviewMode === "signatures"
    ? selectedOrds.length > 0 : start !== "" || end !== "";
  const selectedLabel = reviewMode === "signatures"
    ? `${selectedOrds.length} ${selectedOrds.length === 1 ? "signature" : "signatures"}`
    : `Lines ${start || "?"}${end && end !== start ? `–${end}` : ""}`;
  const selectedCount = `${selection.count || 0} ${reviewMode === "signatures" ? "credited" : "eligible"} ${selection.count === 1 ? "line" : "lines"}`;
  const creditedLines =
    reviewMode === "signatures" && selection.valid
      ? [
          ...new Set(
            signatureUnits
              .filter((unit) => selectedOrds.includes(unit.ord))
              .flatMap((unit) => unit.lines.filter((n) => eligible.has(n))),
          ),
        ].sort((a, b) => a - b)
      : [];
  const creditedRanges = [];
  for (const line of creditedLines) {
    const last = creditedRanges[creditedRanges.length - 1];
    if (last && line === last[1] + 1) last[1] = line;
    else creditedRanges.push([line, line]);
  }
  const creditedRuns = creditedRanges
    .map(([a, b]) => (a === b ? String(a) : `${a}–${b}`))
    .join(", ");
  function actOnFile(action) {
    if (!safeFile || busy || loading || mutationLock.current || !eligible.size || !actor.trim()) return;
    const reviewing = action === "mark";
    requestBroad(
      action,
      {
        baseline: state.baseline.id,
        revision: state.baseline.revision,
        path,
        start: 1,
        end: lines.length,
        ...(reviewing ? { kind: "human" } : {}),
        actor,
        note,
      },
      `${reviewing ? "Mark" : "Stage"} all ${eligible.size} eligible lines in ${path}${reviewing ? " personally reviewed" : ""} on baseline ${state.baseline.id}, recorded by ${actor.trim()}${note.trim() ? `, with note: ${note}` : ", with no note"}.`,
      reviewing
        ? (result) =>
            `Marked ${result.marked} eligible lines personally reviewed`
        : () => "Staged for later review; not reviewed yet",
    );
  }
  const selectedEligible = reviewMode === "signatures" ? creditedLines : selection.valid
    ? [...eligible].filter(line => selection.start <= line && line <= selection.end).sort((a,b)=>a-b) : [];
  const selectionSnapshot = selectionIdentity({
    service:serviceId, project:project?.id, ledger:project?.ledger_id, configDigest,
    baseline:state.baseline?.id, revision:state.baseline?.revision, path, mode:reviewMode,
    start, end, units:selectedOrds, eligible:selectedEligible, actor, note,
  });
  currentSelectionRef.current = selectionSnapshot;
  const anchorId = reviewMode === "signatures"
    ? `signature-unit-${selectedOrds.includes(selectionAnchor?.value) ? selectionAnchor.value : selectedOrds[selectedOrds.length-1]}`
    : `source-line-${selectionAnchor?.mode === "lines" && Number(start) <= selectionAnchor.value && selectionAnchor.value <= Number(end || start) ? selectionAnchor.value : Number(end || start)}`;
  const disabledReason = !safeFile ? "review state is not ready" : busy ? "review is being saved" : !actor.trim() ? "set a reviewer name" : "select eligible lines";
  const fileReady = safeFile && !busy && !loading && eligible.size > 0 && Boolean(actor.trim());
  const fileReason = !file ? "Choose a file first" : !actor.trim() ? "Set a reviewer name" : !eligible.size ? "This file has no eligible lines" : "Review state is not ready";
  const [editingOnMobile,setEditingOnMobile] = useState(false);
  useEffect(()=>{
    if(!isMobile){setEditingOnMobile(false);return;}
    const update=()=>{
      const active=document.activeElement;
      const editing=Boolean(active?.matches?.('input:not([type="checkbox"]):not([type="radio"]),textarea,[contenteditable="true"]'));
      const viewport=window.visualViewport;
      setEditingOnMobile(editing || Boolean(viewport && window.innerHeight-viewport.height>150));
    };
    let frame=0;
    const afterFocus=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(update);};
    document.addEventListener('focusin',afterFocus);document.addEventListener('focusout',afterFocus);
    window.visualViewport?.addEventListener('resize',afterFocus);update();
    return()=>{cancelAnimationFrame(frame);document.removeEventListener('focusin',afterFocus);document.removeEventListener('focusout',afterFocus);window.visualViewport?.removeEventListener('resize',afterFocus);};
  },[isMobile]);
  function copySelectionLink() {
    if(!safeFile || busy || loading || needsReload || !selection.valid || mutationLock.current)return;
    const ranges=reviewMode === "signatures" ? creditedRanges : [[selection.start,selection.end]];
    if(!ranges.length)return;
    if(project)copyStoredLink(ranges.map(([a,b])=>({file:path,start:a,end:b})));
    else copy(createReviewLink(window.location.href,path,state.baseline.id,ranges),"Copied review link");
  }
  function selectionAction(action, snapshot) {
    if(snapshot!==currentSelectionRef.current || mutationLock.current || busy || loading || needsReload || !safeFile){
      setError("The selection or review state changed. Check the selection and try again.");return;
    }
    if(action === "annotation"){
      if(!project || !annotationReady)return;
      if(annotationDraft){setError("Finish or cancel the open annotation first.");return;}
      const anchor=document.getElementById(anchorId)?.getBoundingClientRect();
      const ranges=reviewMode === "signatures" ? creditedRanges.map(r=>[...r]) : [[selection.start,selection.end]];
      let clientId;try{clientId=newClientUuid();}catch(e){setError(e.message);return;}
      setAnnotationDraft({baseline:state.baseline.id, revision:state.baseline.revision, path, ranges,
        ...(reviewMode === "signatures" ? {units:[...selectedOrds]} : {start:selection.start,end:selection.end}),
        actor, comment:"", client_id:clientId, anchorId,
        left:Math.max(8,Math.min(window.innerWidth-328,anchor?.left ?? window.innerWidth/2-160)),
        top:Math.max(8,Math.min(window.innerHeight-280,(anchor?.bottom ?? 60)+8))});return;
    }
    if(action === "copy"){copySelectionLink();return;}
    if(action === "open-review")return selection.valid && Boolean(selectionReviewUrl);
    if(action === "open-live")return selection.valid && Boolean(selectionLiveUrl);
    if(!selectionReady)return;
    if(action === "stage")stageSelection();else markSelection(action);
  }
  function dismissAnnotation() {
    if(busy)return;
    if(annotationDraft?.comment.trim() && !window.confirm("Discard this annotation draft?"))return;
    setAnnotationDraft(null);
  }
  async function annotationWrite(action, body, onSaved) {
    if(annotationDraft && body.client_id!==annotationDraft.client_id)throw Error("Save or cancel the open annotation first.");
    if(mutationLock.current || loading || needsReload)throw Error("Reload review state before saving.");
    mutationLock.current=true;setBusy(true);setError("");let saved=false;
    try {
      const result=await api(action,body,true);saved=true;onSaved?.(result);
      try {await refresh();} catch(e) {setNeedsReload(true);setError(`Saved. Reload review state before continuing: ${e.message}`);}
      return result;
    } catch(e) {
      if(!saved && /changed; reload|baseline changed/i.test(e.message))setNeedsReload(true);
      throw e;
    } finally {mutationLock.current=false;setBusy(false);}
  }
  async function saveAnnotation() {
    const d=annotationDraft;if(!d)return;
    if(state.baseline?.id!==d.baseline || path!==d.path || state.baseline?.revision!==d.revision){setAnnotationDraft({...d,error:"The file or review state changed. This draft still belongs to its original selection; return there and reload before trying again."});return;}
    const {baseline,revision,path:target,units,start,end,actor:author,comment,client_id}=d;
    try {await annotationWrite("annotation_add",{baseline,revision,path:target,...(units?{units}:{start,end}),actor:author,comment,client_id},()=>{setAnnotationDraft(null);setCopyMessage("Annotation saved");});}
    catch(e){setAnnotationDraft(x=>x?{...x,error:e.message}:x);}
  }
  async function changeAnnotation(item,action,comment) {
    try {await annotationWrite(action,{baseline:state.baseline.id,revision:state.baseline.revision,id:item.id,version:item.version,actor,...(comment===undefined?{}:{comment})});return true;}
    catch(e){setError(e.message);return e.message;}
  }
  async function importAnnotation(d,id) {
    const result=await annotationWrite("annotation_add",{baseline:state.baseline.id,revision:state.baseline.revision,path:d.path,start:d.start,end:d.end,actor,comment:d.comment || "",client_id:id,imported:true,import_commit:d.commit,target_baseline:d.baseline ?? d.snapshot});
    return result.annotation;
  }
  const latestReportId = state.last_advance?.highlight_id;
  const report = project ? bannerReport(state.last_advance, storedEvidence) : null;
  let reportStorage = null;
  try { reportStorage = window.localStorage; } catch {}
  const showReport = report && !dismissedReports.has(report.id) && !reportDismissed(reportStorage,storagePrefix,report.id);
  function hideReport() {
    if (!report) return;
    dismissReport(reportStorage,storagePrefix,report.id);
    setDismissedReports(previous => new Set([...previous,report.id]));
  }
  function openLatestReport() {
    if (!latestReportId) return;
    restoreReport(reportStorage,storagePrefix,latestReportId);
    setDismissedReports(previous => {const next=new Set(previous);next.delete(latestReportId);return next;});
  }
  const editorLine = Number(start) || (creditedLines.length ? Math.min(...creditedLines) : null);
  const editorIssue = editorCollision(editorProfile,file,state.files.map(f=>({...f,repository_id:f.repository_id || state.baseline?.sources?.find(s=>s.source_id===f.source_id)?.repository_id})));
  const liveTarget = file && !editorIssue ? {root:"checkout",repository_id:file.repository_id,repo_path:file.repo_path,commit_id:file.commit_id} : null;
  const baselineTarget = file && !editorIssue && cursorSnapshot?.path===path && cursorSnapshot?.baseline===state.baseline?.id ? cursorSnapshot.target : null;
  const selectionLine = selectionEditorLine({
    mode:reviewMode, anchor:selectionAnchor, start:selection.start, end:selection.end,
    selected:selectedOrds, units:signatureUnits, eligible:file?.eligible,
  });
  const selectionReviewUrl = project ? editorUrl(editorProfile,baselineTarget,selectionLine) : null;
  const selectionLiveUrl = project ? editorUrl(editorProfile,liveTarget,selectionLine) : null;
  const reviewEditorReason = editorIssue || (!editorProfile || editorProfile.editor === "none"
    ? "Choose an editor profile in Settings." : "Review worktree mapping or target is unavailable.");
  const liveEditorReason = editorIssue || (!editorProfile || editorProfile.editor === "none"
    ? "Choose an editor profile in Settings." : "Live checkout mapping is unavailable.");
  const selectionEditorName = project && editorProfile?.editor === "vscode" ? "VS Code" : "Cursor";
  useEffect(()=>{if(onEditorTargets)onEditorTargets({file,live:liveTarget,baseline:baselineTarget,liveUrl:editorUrl(editorProfile,liveTarget,editorLine),baselineUrl:editorUrl(editorProfile,baselineTarget,editorLine)});},[file,cursorSnapshot,editorProfile,start,selectedOrds]);
  function stageSelection() {
    if (!selectionReady || mutationLock.current) return;
    stageAction(
      "stage_add",
      reviewMode === "signatures"
        ? { path, units: [...selectedOrds], actor, note }
        : { path, start: selection.start, end: selection.end, actor, note },
    );
  }
  function markSelection(kind) {
    if (!selectionReady || mutationLock.current) return;
    mark(
      kind,
      selection.start,
      selection.end,
      reviewMode === "signatures" ? [...selectedOrds] : null,
    );
  }
  const filesPanel = (
    <FileNavigator
      contextEnabled={!project}
      showFiles={showFiles}
      onClose={() => {setShowFiles(false);if(!isMobile)saveUI({files_visible:false});}}
      files={state.files.map(item=>({...item,displayPath:displayFilePath(item,sourceLabels)}))}
      filter={filter}
      setFilter={setFilter}
      reviewMode={reviewMode}
      tree={tree}
      path={path}
      onOpen={(p) => {
        const index = linkHighlight?.targets.findIndex((t) => t.file === p);
        if (index >= 0) setHighlightIndex(index);
        if (isMobile) setShowFiles(false);
        open(p).catch((e) => setError(e.message));
      }}
      highlightFiles={highlightFiles}
      metricNoun={metricNoun}
    />
  );

  return (
    <main className={focusMode ? "focus-mode" : ""}>
      <FileFinder open={finderOpen} onOpenChange={setFinderOpen} files={state.files} labels={sourceLabels} returnFocus={()=>finderReturnRef.current?.isConnected ? finderReturnRef.current : finderTriggerRef.current} onChoose={async (item,parsed,isActive)=>{
        if(busy||loading||needsReload||!state.baseline)throw Error('Review state is not ready.');
        const baseline=state.baseline;
        const data=await api('file',{baseline:baseline.id,path:item.path});
        if(!isActive())return false;
        if(baselineRef.current!==baseline.id)throw Error('The baseline changed. Open the file again.');
        if(parsed.start!==null){
          const count=data.line_count??sourceLines(data.content).length;
          if(parsed.end>count)throw Error(`This file has ${count} lines. Enter a line range within the file.`);
        }
        if(!(await open(item.path,baseline,false,data)))return false;
        if(parsed.start!==null){changeMode('lines');setStart(String(parsed.start));setEnd(String(parsed.end));setSelectionAnchor({mode:"lines",value:parsed.start});setRangeJump({line:parsed.start,id:makeId()});}
        setError('');return true;
      }}/>
      <FocusDialog open={Boolean(surface)} onClose={()=>{if(busy)return;if(annotationEditDirty && !window.confirm("Discard changes to this annotation?"))return;setAnnotationEditDirty(false);setSurface(null);}} title={{staging:"Staging",annotations:"Annotations",history:"Review history",settings:"Review settings",context:"Context checks"}[surface] || "Review"}>
        {surface==="staging" && <><p>Staged ranges do not count as reviewed until marked together.</p>{staged.map(item=><article className="annotation-record" key={item.id}><strong>{item.path}:{item.start}–{item.end}</strong><small>Baseline {item.baseline}{item.baseline!==state.baseline?.id ? " · older baseline" : ""}</small><div className="annotation-actions"><Button variant="outline" disabled={item.baseline!==state.baseline?.id} onClick={()=>{setSurface(null);jumpToRange(item);}}>Go to lines</Button><Button variant="outline" disabled={busy || loading || needsReload} onClick={()=>stageAction("stage_remove",{id:item.id})}>Remove</Button></div>{item.note && <p>{item.note}</p>}</article>)}<Button disabled={busy || loading || needsReload || !currentStaged.length} onClick={()=>{setSurface(null);stageAction("stage_commit");}}>Mark {currentStaged.length} staged ranges personally reviewed</Button></>}
        {surface==="annotations" && <AnnotationList currentPath={path} currentLanguage={file?.language} records={state.annotations || []} baseline={state.baseline?.id} busy={busy || loading || needsReload} legacy={comments} storagePrefix={storagePrefix} onEditDirty={setAnnotationEditDirty} onCopy={copy} onCopyLink={copyStoredLink} onImport={importAnnotation} onUpdate={(item,comment)=>changeAnnotation(item,"annotation_update",comment)} onRemove={item=>changeAnnotation(item,"annotation_remove")} onJump={item=>{setSurface(null);jumpToRange({...item,start:item.ranges[0][0],end:item.ranges[0][1]});}}/>}
        {surface==="settings" && <><ReviewSettings actor={actor} setActor={setActor} onActorFocus={()=>{actorEditing.current=true;}} onActorBlur={()=>{actorEditing.current=false;if(actor!==(latestUi.current.reviewer??""))saveUI({reviewer:actor});}} note={note} setNote={setNote}/><Button variant="outline" onClick={()=>setSurface("annotations")}>Import local drafts ({comments.length})</Button></>}
        {surface==="context" && <><p>{contextPaths.length} files need a context check.</p><div className="annotation-actions"><Button variant="outline" disabled={!contextPosition.previous} onClick={()=>navigateContext(contextPosition.previous)}>Previous</Button><Button variant="outline" disabled={!contextPosition.next} onClick={()=>navigateContext(contextPosition.next)}>Next</Button></div><Button variant="outline" disabled={!safeFile || !contextPaths.includes(path) || busy || !actor.trim()} onClick={checkContext}>Mark current context checked</Button><Button variant="outline" disabled={!contextNavigationReady || !contextPaths.length || !actor.trim()} onClick={()=>{setSurface(null);checkAllContexts();}}>Mark all context checked</Button></>}
        {surface==="history" && <><p className="muted">{path}</p>{file?.history?.length ? file.history.map(e=><div className="event" key={e.id}><b>{e.kind}</b>{e.start!=null && ` · lines ${e.start}–${e.end}`}<small>{e.actor} · {e.created}{e.note && ` · ${e.note}`}</small></div>) : <p>No review actions for this file yet.</p>}</>}
      </FocusDialog>
      <header className="appbar">
        <Button
          ref={filesTriggerRef}
          variant="ghost"
          size="sm"
          onClick={() => {setShowFiles(!showFiles);if(!isMobile)saveUI({files_visible:!showFiles});}}
          aria-label="Show files sidebar"
        >
          Files
        </Button>
        {navigation ? navigation({busy:busy || loading,onReviewSettings:()=>setSurface("settings")}) : <strong className="app-name">AD review</strong>}
        {project && state.baseline ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="sm" disabled={busy || loading} className="app-baseline baseline-trigger" title={state.baseline.sources ? state.baseline.sources.map(s=>`${s.source_id || s.id}: ${s.commit_id}`).join("; ")+" · "+baselineNotes : baselineNotes} />}>
              {state.baseline.vector ? "Snapshot" : "Baseline"} {state.baseline.id}{" "}<code>{state.baseline.commit_id.slice(0,12)}</code>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="baseline-menu">
              {latestReportId ? <DropdownMenuItem render={<a href={storedHighlightLink(window.location.href,project.id,project.ledger_id,latestReportId)} />} onClick={openLatestReport}>Open latest advance report</DropdownMenuItem> : <DropdownMenuItem disabled>No advance report yet</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : <span className="app-baseline" title={baselineNotes}>{state.baseline ? <>{state.baseline.vector ? "Snapshot" : "Baseline"} {state.baseline.id}{" "}<code>{state.baseline.commit_id.slice(0,12)}</code></> : "No baseline"}</span>}
        {project && <Button className="app-shortcut" variant="outline" size="sm" disabled={busy || loading || needsReload || state.needs_recovery || !actor.trim() || !canAdvance} onClick={advance}>{state.baseline ? "Update baseline" : "Start reviewing"}</Button>}
        {state.baseline &&
          (dev?.ahead > 0 || dev?.dirty || dev?.ref_matches === false) && (
            <span className="baseline-health" role="status">
              <span className="baseline-health-text">
                {[
                  dev?.ahead > 0 ? `${dev.ahead} ahead` : null,
                  dev?.dirty ? "Uncommitted edits" : null,
                  dev?.ref_matches === false ? "Ref mismatch" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              <Button
                className="baseline-health-button"
                variant="outline"
                size="icon-xs"
                aria-label={`Baseline status: ${baselineNotes}. Show overview`}
                title={project && state.baseline?.sources ? state.baseline.sources.map(s=>`${s.source_id || s.id}: ${s.commit_id}`).join("; ")+" · "+baselineNotes : baselineNotes}
                onClick={() => {setFocusMode(false);saveUI({overview_visible:true});}}
              >
                !
              </Button>
            </span>
          )}
        <span className="app-spacer" />
        {!project && (
        <Button
          className="app-shortcut"
          variant="ghost"
          size="sm"
          onClick={openContextChecks}
          disabled={!contextNavigationReady}
        >
          Context {contextPaths.length}
        </Button>
        )}
        {staged.length > 0 && <Button className="review-count" variant="ghost" size="sm" onClick={()=>setSurface("staging")}>Staging {staged.length}</Button>}
        {(state.annotations || []).length > 0 && <Button className="review-count" variant="ghost" size="sm" onClick={()=>setSurface("annotations")}>Annotations {(state.annotations || []).length}</Button>}
        <ViewMenu
          theme={theme}
          onTheme={() => {const next=theme === "dark" ? "light" : "dark";setTheme(next);saveUI({theme:next});}}
          onFullscreen={toggleFullscreen}
          fullscreen={isFullscreen}
          onOverview={() => {setFocusMode(!focusMode);saveUI({overview_visible:focusMode});}}
          focusMode={focusMode}
          hasPrevious={Boolean(file?.previous)}
          showPrevious={showPrevious}
          onPrevious={()=>setShowPrevious(!showPrevious)}
        />
      </header>
      <AlertDialog
        open={Boolean(confirmation)}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm review scope</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmation?.scope}
            </AlertDialogDescription>
            {confirmation?.action === "context_all" && (
              <ul
                className="context-confirm-paths"
                aria-label="Files whose context flags will be cleared"
              >
                {confirmation.body.paths.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmBroad}>
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {showReport && <section className="notice reopened-report" aria-label="Reopened review report">
        <strong>Review changes</strong>
        <a href={storedHighlightLink(window.location.href,project.id,project.ledger_id,report.id)}>Open saved report</a>
        <Button variant="ghost" size="sm" onClick={hideReport} aria-label="Dismiss review report">Dismiss</Button>
        {storedEvidence?.id===report.id && storedEvidence?.deleted?.length>0 && <details><summary>Removed or excluded reviewed locations ({storedEvidence.deleted.length})</summary>{storedEvidence.deleted.map((item,i)=><div key={i}><p><code>{item.file || item.path}</code> · last location before removal: baseline {item.baseline || item.old_baseline || storedEvidence.previous_baseline} · lines {item.start}–{item.end ?? item.start}{item.comment ? <span> · {item.comment}</span> : null}</p>{item.origins?.map((origin,j)=><p key={j}>Review credit evidence: baseline {origin.baseline} · <code>{origin.file}:{origin.line}</code> · {origin.kind}</p>)}</div>)}</details>}
        <span>Unchanged lines keep their review marks. Added lines start pending.</span>
      </section>}
      {needsReload && (
        <div className="notice" role="status">
          Review state needs reloading before another action.{" "}
          <Button
            variant="outline"
            disabled={busy || loading}
            onClick={reloadReview}
          >
            Reload review state
          </Button>
        </div>
      )}
      {!focusMode && (
        <section className="overview">
          <div className="overview-heading">
            <h2>Overview</h2>
            <Button variant="outline" disabled={!file || loading} title={file ? `Recent review actions for ${path}` : "Choose a file to view its review history"} onClick={()=>setSurface("history")}>Review history</Button>
            <Button variant="ghost" onClick={() => {setFocusMode(true);saveUI({overview_visible:false});}}>
              Close overview
            </Button>
            <Button
              disabled={busy || loading || needsReload || state.needs_recovery || (project && !actor.trim()) || !canAdvance}
              onClick={advance}
            >
              Advance to development tip
            </Button>
          </div>
          <section className="summary">
            <div>
              <b>{human.toLocaleString()}</b>
              <span>Personally reviewed</span>
            </div>
            <div>
              <b>{agent.toLocaleString()}</b>
              <span>Agent accepted</span>
            </div>
            <div>
              <b>
                {Math.max(0, total - human - agent - deferred).toLocaleString()}
              </b>
              <span>
                {reviewMode === "signatures"
                  ? "Pending signatures"
                  : "Pending lines"}
              </span>
            </div>
            <div>
              <b>{deferred.toLocaleString()}</b>
              <span>Deferred</span>
            </div>
            <div className="snapshot">
              <span>Baseline</span>
              <strong>
                {state.baseline
                  ? "#" +
                    state.baseline.id +
                    " " +
                    state.baseline.commit_id.slice(0, 12)
                  : "No baseline yet"}
              </strong>
              <small>{baselineNotes}</small>
            </div>
          </section>
          <section className="pace" aria-label="Review pace">
            <div>
              <span className="eyebrow">
                Your review pace in the last 7 days
              </span>
              <strong>
                {pace.perDay.toFixed(1)} <small>lines / calendar day</small>
              </strong>
              <p>
                {pace.reviewed.toLocaleString()} personally reviewed lines
                recorded in the last 7 days.
              </p>
            </div>
            <div>
              <span className="eyebrow">Estimated time remaining</span>
              <strong>
                {pace.days === null
                  ? "Not enough activity"
                  : pace.days === 0
                    ? "Complete"
                    : `${pace.days} ${pace.days === 1 ? "day" : "days"}`}
              </strong>
              <p>
                {pace.remaining.toLocaleString()} eligible lines remain,
                including deferred lines.
              </p>
            </div>
            <p className="pace-explanation">
              Estimate uses the last 7 calendar days, including days with no
              activity. Agent-accepted lines reduce what remains but are not
              counted in your pace. Repeated reviews on different days or
              baselines count again; code changes can alter the estimate.
            </p>
          </section>
        </section>
      )}
      <div
        className={
          "workspace" +
          (!showFiles ? " files-hidden" : "") +
          " review-hidden"
        }
        ref={workspaceRef}
        style={{
          "--sidebar-width": `${sidebarWidth}px`,
        }}
      >
        {isMobile ? (
          <Sheet open={showFiles} onOpenChange={setShowFiles}>
            <SheetContent
              side="left"
              finalFocus={filesTriggerRef}
              showCloseButton={false}
              className="mobile-sheet"
            >
              <SheetTitle className="sr-only">Files</SheetTitle>
              {filesPanel}
            </SheetContent>
          </Sheet>
        ) : (
          filesPanel
        )}
        <div
          className="sidebar-resize"
          hidden={!showFiles}
          role="separator"
          aria-label="Resize files sidebar"
          aria-orientation="vertical"
          aria-controls="files-sidebar"
          aria-valuemin={180}
          aria-valuemax={600}
          aria-valuenow={sidebarWidth}
          tabIndex={0}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            e.preventDefault();
          }}
          onPointerUp={() => persistSidebar(sidebarWidth)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              resizeSidebar(
                e.clientX - workspaceRef.current.getBoundingClientRect().left,
              );
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              resizeSidebar(sidebarWidth + (e.key === "ArrowRight" ? 10 : -10));
              persistSidebar(Math.max(180,Math.min(600,sidebarWidth + (e.key === "ArrowRight" ? 10 : -10))));
            } else if (e.key === "Home") {
              e.preventDefault();
              resizeSidebar(180); persistSidebar(180);
            } else if (e.key === "End") {
              e.preventDefault();
              resizeSidebar(600); persistSidebar(600);
            }
          }}
        >
          <span aria-hidden="true" />
        </div>
        <section ref={editorRef} className={`editor${hasSelection ? " selection-active" : ""}`}>
          <div className="editor-head">
            <div className="file-identity" title={path}>
              <h2>{path ? path.split("/").pop() : "Choose a file"}</h2>
              <span>{path ? path.split("/").slice(0, -1).join("/") : ""}</span>
            </div>
            <TooltipProvider delay={250}><Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Copy file path" disabled={!safeFile || (project && !file?.repo_path)} onClick={() => copy(project ? file.repo_path : relativePath(path), "Copied file path")} />}><Copy size={16} aria-hidden="true" /></TooltipTrigger><TooltipContent>Copy file path</TooltipContent></Tooltip></TooltipProvider>
            <Button ref={finderTriggerRef} variant="ghost" size="icon-sm" onClick={showFinder} aria-label="Find file" title="Find file (⌘P / Ctrl+P)"><Search size={16} aria-hidden="true"/></Button>
            <ReviewModeToggle mode={reviewMode} onChange={value=>{changeMode(value);saveUI({review_mode:value});}} signaturesAvailable={!project || Boolean(file?.units?.length)} />
            <div className="file-actions" aria-label="Whole-file actions">
              <Button variant="outline" size="sm" disabled={!fileReady} title={!fileReady ? fileReason : "Mark the entire file personally reviewed"} onClick={()=>actOnFile("mark")}>Mark file reviewed</Button>
              <Button variant="outline" size="sm" disabled={!fileReady} title={!fileReady ? fileReason : "Stage the entire file"} onClick={()=>actOnFile("stage_add")}>Stage file</Button>
            </div>
          </div>
          {linkHighlight && <section className="reader-highlights" aria-label="Agent highlights"><div className="annotation-actions"><strong>Agent highlights {highlightIndex+1} / {linkHighlight.targets.length}</strong><Button variant="outline" size="sm" disabled={highlightIndex===0} onClick={()=>moveHighlight(highlightIndex-1)}>Previous</Button><Button variant="outline" size="sm" disabled={highlightIndex===linkHighlight.targets.length-1} onClick={()=>moveHighlight(highlightIndex+1)}>Next</Button><Button variant="outline" size="sm" onClick={()=>setShowHighlightPreview(v=>!v)}>{showHighlightPreview?"Hide highlights":"Show highlights"}</Button><Button variant="outline" size="sm" onClick={clearHighlight}>Remove highlights</Button></div><details open={highlightsOpen} onToggle={e=>setHighlightsOpen(e.currentTarget.open)}><summary>{currentTarget?.file} · lines {currentTarget?.start}–{currentTarget?.end}</summary>{linkHighlight.targets.map((t,i)=><article id={`highlight-card-${i}`} key={i}><Button variant="ghost" onClick={()=>moveHighlight(i)}>{t.file}:{t.start}–{t.end}</Button>{t.comment && <AnnotationMarkdown text={t.comment} fileLanguage={annotationFileLanguage(t.file,path,file?.language)}/>}</article>)}</details></section>}
          {project && state.upgrade_required && <div className="notice">This project uses the previous ledger format. Stop its service and run the explicit backed-up CLI upgrade before changing review state.</div>}
          {project && !actor.trim() && <div className="notice">Set your reviewer name in Review settings or Configuration before recording a review.</div>}
          {project && state.needs_recovery && <div className="notice">A baseline update needs recovery. Review the frozen operation before choosing an action. {['finish','rollback'].map(mode=><Button key={mode} variant="outline" disabled={busy||loading} onClick={()=>requestBroad('recover',{plan_id:state.recovery.plan_id,mode,actor},`${mode==='finish'?'Complete':'Roll back'} the interrupted baseline update ${state.recovery.plan_id}. Repository refs will be checked before changes.`,()=>"Baseline operation recovered")}>{mode==='finish'?'Complete update':'Roll back update'}</Button>)}</div>}
          {project && file?.notice && <div className="notice">{file.notice} Line review remains available.</div>}
          {editorIssue && <div className="notice">{editorIssue}</div>}
          {!file ? (
            <div className="empty">
              <h3>
                {loading
                  ? "Loading file…"
                  : project && !state.baseline ? "Set up your first baseline" : "Choose a file to start reviewing."}
              </h3>
              <p>
                {project && !state.baseline ? "Preview the repository commits and included files before you start. Review marks are saved separately for this project." : !state.baseline && focusMode
                  ? "Open Show overview and advance to the development tip to start."
                  : "Select lines or signatures, then mark them reviewed."}
              </p>
              {project && !state.baseline && <Button disabled={busy || loading || needsReload || !actor.trim()} onClick={advance}>Start reviewing</Button>}
            </div>
          ) : reviewMode === "signatures" ? (
            <SignatureList
              units={signatureUnits}
              visibility={sigVis}
              onVisibility={value=>{if(!busy&&!loading){setSigVis(value);saveUI({signature_visibility:value});}}}
              grouped={groupVis}
              onGrouped={value=>{if(!busy&&!loading){setGroupVis(value);saveUI({group_by_visibility:value});}}}
              selected={selectedOrds}
              onSelect={selectSignature}
              onClear={() => {
                if (!busy && !loading && !mutationLock.current) clearSignatures();
              }}
              openBodies={openBodies}
              onToggleBody={(ord) =>
                setOpenBodies((current) => ({
                  ...current,
                  [ord]: !current[ord],
                }))
              }
              staged={staged}
              baseline={state.baseline?.id}
              path={path}
              eligible={eligible}
              multiSelect={multiSelect}
              onMultiSelect={value=>{if(!busy&&!loading)setMultiSelect(value);}}
              onGestureStart={startSelectionGesture}
              hasTextSelection={hasReaderTextSelection}
            />
          ) : (
            <>
              <div
                className="code"
                ref={codeRef}
                onPointerDownCapture={startSelectionGesture}
                onScroll={(e) => savePosition(e.currentTarget)}
                aria-label="Source code"
              >
                {lines.map((line, i) => {
                  const n = i + 1,
                    kind = file.marks[n] || "pending",
                    isStaged =
                      eligible.has(n) &&
                      currentStaged.some(
                        (t) => t.path === path && t.start <= n && n <= t.end,
                      );
                  return (
                    <div className="source-row" key={n}>
                      <button
                        type="button"
                        id={`source-line-${n}`}
                        aria-pressed={Boolean(
                          start &&
                            Number(start) <= n &&
                            n <= Number(end || start),
                        )}
                        title={`Line ${n}: ${reviewLabel(eligible.has(n) ? kind : "excluded")}${isStaged ? " · staged" : ""}`}
                        aria-label={`Line ${n}: ${reviewLabel(eligible.has(n) ? kind : "excluded")}${isStaged ? ", staged" : ""}: ${line}`}
                        className={
                          "line " +
                          (eligible.has(n) ? kind : "excluded") +
                          (start &&
                          Number(start) <= n &&
                          n <= Number(end || start)
                            ? " selected"
                            : "") +
                          (showHighlightPreview &&
                          linkHighlight?.targets.some(
                            (t) =>
                              t.file === path && t.start <= n && n <= t.end,
                          )
                            ? " linked"
                            : "") +
                          (isStaged ? " staged" : "") +
                          (braceFlash?.path === path && braceFlash.baseline === state.baseline?.id && braceFlash.content === file.content && braceFlash.line === n ? " brace-flash" : "")
                        }
                        onClick={() => {
                          if (busy || loading || hasReaderTextSelection()) return;
                          const [from, to] = selectLine(start, end, n);
                          clearSignatures();
                          setStart(from);
                          setEnd(to);
                          setSelectionAnchor({mode:"lines",value:n});
                          const targetIndex = showHighlightPreview
                            ? linkHighlight?.targets.findIndex(
                                (t) =>
                                  t.file === path && t.start <= n && n <= t.end,
                              )
                            : -1;
                          if (targetIndex >= 0) {
                            setHighlightIndex(targetIndex);
                            setHighlightsOpen(true);


                            setTimeout(
                              () =>
                                document
                                  .getElementById(
                                    `highlight-card-${targetIndex}`,
                                  )
                                  ?.scrollIntoView({ block: "nearest" }),
                              50,
                            );
                          }
                        }}
                      >
                        <span className="gutter">{n}</span>
                        <code>
                          {highlighted[i]?.length
                            ? highlighted[i].map((token, j) => (
                                <span className={token.classes} key={j}>
                                  {token.text}
                                </span>
                              ))
                            : line || " "}
                        </code>
                      </button>
                      {braceMatch && braceMatch.line === n && <BraceHelper match={braceMatch} scrollerRef={codeRef} disabled={busy || loading || !safeFile || Boolean(annotationDraft) || annotationEditDirty} onGo={() => {
                        if (!safeFile || busy || loading || mutationLock.current || annotationDraft || annotationEditDirty) return;
                        document.getElementById(`source-line-${braceMatch.end}`)?.scrollIntoView({block:"center", inline:"nearest"});
                        clearTimeout(braceTimer.current);
                        setBraceFlash({path, baseline:state.baseline?.id, content:file.content, line:braceMatch.end});
                        braceTimer.current = setTimeout(() => setBraceFlash(null), 1400);
                      }} onSelect={() => {
                        if (!safeFile || busy || loading || mutationLock.current || annotationDraft || annotationEditDirty) return;
                        clearSignatures();
                        setStart(String(braceMatch.line)); setEnd(String(braceMatch.end));
                        setSelectionAnchor({mode:"lines", value:braceMatch.line});
                      }} /> }
                    </div>
                  );
                })}
              </div>
              {showPrevious && (
                <div className="previous">
                  <h3>Previous baseline</h3>
                  <pre>{file.previous}</pre>
                </div>
              )}
            </>
          )}
          <FloatingSelectionActions
            pinned={project?.ui?.toolbar_pinned}
            anchorFraction={project?.ui?.toolbar_anchor_fraction}
            onSaveAnchor={fraction=>onPreferencesSave({toolbar_anchor_fraction:fraction})}
            onSavePinned={async pinned=>{try{await onPreferencesSave({toolbar_pinned:pinned});return true;}catch{return false;}}}
            active={hasSelection || Boolean(annotationDraft)}
            contextKey={JSON.stringify([serviceId,project?.id,project?.ledger_id,state.baseline?.id,path,reviewMode])}
            editorRef={editorRef} anchorId={!hasSelection && annotationDraft ? annotationDraft.anchorId : anchorId} scope={selectedLabel} count={selectedCount}
            composer={annotationDraft && <AnnotationComposer draft={annotationDraft} setDraft={setAnnotationDraft} onCancel={dismissAnnotation} onSave={saveAnnotation} busy={busy} currentBaseline={state.baseline} currentPath={path}/>}
            ready={selectionReady && !annotationDraft} annotationEnabled={Boolean(project)} annotationReady={annotationReady && !annotationDraft} canCopy={safeFile && !busy && selection.valid} disabledReason={annotationDraft ? "Finish or cancel the annotation" : disabledReason} busy={busy || loading}
            snapshot={selectionSnapshot} onAction={selectionAction} onClear={clearSelectionWithFocus}
            onReturn={returnToSelection} entryRef={selectionBarRef}
            reviewEditorUrl={selectionReviewUrl} liveEditorUrl={selectionLiveUrl} editorName={selectionEditorName}
            reviewEditorReason={reviewEditorReason} liveEditorReason={liveEditorReason}
            hidden={selectionGesture || (isMobile && ((editingOnMobile && !annotationDraft) || finderOpen || Boolean(confirmation) || showFiles || Boolean(surface)))}
          />
          <div className="reader-status" role="status">{copyMessage}</div>
        </section>
      </div>
    </main>
  );
}
