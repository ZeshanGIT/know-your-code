import React, {useEffect,useRef,useState} from "react";
import {
  PanelLeftClose,
  PanelRightClose,
  Eye,
  EyeOff,
  Trash2,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { relativePath, formatComments } from "./review-comments.js";
import { FileTree } from "./workbench-views.jsx";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "./ui/collapsible";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./ui/tabs";
import { createReviewLink } from "./review-links.js";
export function FileNavigator({
  contextEnabled=true,
  showFiles,
  onClose,
  files,
  filter,
  setFilter,
  reviewMode,
  tree,
  path,
  onOpen,
  highlightFiles,
  metricNoun,
}) {
  return (
    <aside id="files-sidebar" hidden={!showFiles}>
      <div className="aside-head">
        <h2>Files</h2>
        <span className="aside-controls">
          <span>{files.length}</span>
          <Button
            variant="outline"
            className="icon-button"
            onClick={() => onClose()}
            aria-controls="files-sidebar"
            aria-label="Hide files sidebar"
            title="Hide files sidebar"
          >
            <PanelLeftClose size={17} aria-hidden="true" />
          </Button>
        </span>
      </div>
      <Input
        placeholder="Filter files"
        aria-label="Filter files"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !filter.trim()) return;
          const match = files.find((item) =>
            (item.path.toLowerCase().includes(filter.trim().toLowerCase()) || item.displayPath?.toLowerCase().includes(filter.trim().toLowerCase())),
          );
          if (match) {
            event.preventDefault();
            onOpen(match.path);
          }
        }}
      />
      <div className="tree-legend">
        {reviewMode === "signatures"
          ? "Reviewed signatures"
          : "Reviewed + agent accepted"}{" "}
        {contextEnabled && <><span className="tree-changed">!</span> context check</>}
      </div>
      <div className="file-list">
        <FileTree
          nodes={tree}
          selected={path}
          onOpen={onOpen}
          filter={filter}
          highlightFiles={highlightFiles}
          noun={metricNoun}
        />
        {filter && tree.length === 0 && (
          <p className="tree-empty">No matching files.</p>
        )}
      </div>
    </aside>
  );
}
export function ReviewDetails({
  contextEnabled=true,
  onCopyReviewLink=null,
  onCopySavedLink=null,
  pathFormatter=relativePath,
  linkIdentity=null,
  showReview,
  setShowReview,
  inspectorTab,
  setInspectorTab,
  creditedRuns,
  linkHighlight,
  highlightsOpen,
  setHighlightsOpen,
  showHighlightPreview,
  setShowHighlightPreview,
  clearHighlight,
  highlightIndex,
  moveHighlight,
  currentTarget,
  reviewMode,
  start,
  end,
  busy,
  loading,
  setStart,
  setEnd,
  path,
  safeFile,
  selection,
  selectionReady,
  copy,
  state,
  actor,
  setActor,
  note,
  setNote,
  noteFocusRequest=0,
  markSelection,
  file,
  lines,
  stageAction,
  checkContext,
  contextPaths,
  contextPosition,
  contextNavigationReady,
  navigateContext,
  checkAllContexts,
  currentStaged,
  staged,
  stagedOpen,
  setStagedOpen,
  jumpToRange,
  needsReload,
  rangesOpen,
  setRangesOpen,
  draftComment,
  setDraftComment,
  addComment,
  comments,
  setComments,
}) {
  const [selectionOptionsOpen,setSelectionOptionsOpen]=useState(true);
  const noteInputRef=useRef(null);
  useEffect(()=>{
    if(!noteFocusRequest)return;
    setSelectionOptionsOpen(true);
    const timer=setTimeout(()=>noteInputRef.current?.focus(),100);
    return()=>clearTimeout(timer);
  },[noteFocusRequest]);
  return (
    <aside className="review" id="review-sidebar" hidden={!showReview}>
      <div className="aside-head">
        <h2>Review details</h2>
        <Button
          variant="outline"
          className="icon-button"
          onClick={() => setShowReview(false)}
          aria-controls="review-sidebar"
          aria-label="Hide review sidebar"
          title="Hide review sidebar"
        >
          <PanelRightClose size={17} aria-hidden="true" />
        </Button>
      </div>
      <Tabs
        value={inspectorTab}
        onValueChange={setInspectorTab}
        className="inspector-tabs"
      >
        <TabsList className="inspector-tab-list">
          <TabsTrigger value="selection">Selection</TabsTrigger>
          <TabsTrigger value="queue">Queue</TabsTrigger>
          <TabsTrigger value="notes">Notes</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>
        <TabsContent value="selection">
          {creditedRuns && (
            <p className="credited-runs">Credited lines: {creditedRuns}</p>
          )}{" "}
          {linkHighlight && (
            <section className="linked-section" aria-label="Agent highlights">
              <div className="linked-section-header">
                <Button
                  variant="outline"
                  className="linked-section-toggle"
                  aria-expanded={highlightsOpen}
                  onClick={() => setHighlightsOpen(!highlightsOpen)}
                >
                  <span>{highlightsOpen ? "▾" : "▸"} Agent highlights</span>
                  <span>{linkHighlight.targets.length}</span>
                </Button>
                <Button
                  variant="outline"
                  className="icon-button"
                  onClick={() => setShowHighlightPreview((v) => !v)}
                  aria-label={
                    showHighlightPreview
                      ? "Hide highlights in preview"
                      : "Show highlights in preview"
                  }
                  title={
                    showHighlightPreview
                      ? "Hide highlights in preview"
                      : "Show highlights in preview"
                  }
                  aria-pressed={!showHighlightPreview}
                >
                  {showHighlightPreview ? (
                    <EyeOff size={16} aria-hidden="true" />
                  ) : (
                    <Eye size={16} aria-hidden="true" />
                  )}
                </Button>
                <Button
                  variant="outline"
                  className="icon-button clear-highlights"
                  onClick={clearHighlight}
                  aria-label="Remove highlights"
                  title="Remove highlights"
                >
                  <Trash2 size={16} aria-hidden="true" />
                </Button>
              </div>
              {highlightsOpen && (
                <>
                  <nav
                    className="sidebar-highlight-nav"
                    aria-label="Highlight navigation"
                  >
                    <Button
                      variant="outline"
                      disabled={highlightIndex === 0}
                      onClick={() => moveHighlight(highlightIndex - 1)}
                    >
                      {highlightIndex === 0
                        ? "First highlight"
                        : linkHighlight.targets[highlightIndex - 1].file !==
                            currentTarget.file
                          ? "Previous file"
                          : "Previous highlight"}
                    </Button>
                    <span aria-live="polite">
                      {highlightIndex + 1} / {linkHighlight.targets.length}
                    </span>
                    <Button
                      variant="outline"
                      disabled={
                        highlightIndex === linkHighlight.targets.length - 1
                      }
                      onClick={() => moveHighlight(highlightIndex + 1)}
                    >
                      {highlightIndex === linkHighlight.targets.length - 1
                        ? "Last highlight"
                        : linkHighlight.targets[highlightIndex + 1].file !==
                            currentTarget.file
                          ? "Next file"
                          : "Next highlight"}
                    </Button>
                  </nav>
                  <div className="linked-list">
                    {linkHighlight.targets.map((t, i) => (
                      <article
                        id={`highlight-card-${i}`}
                        key={i}
                        className={
                          "linked-card " +
                          (i === highlightIndex ? "active" : "")
                        }
                      >
                        <Button
                          variant="outline"
                          className="linked-jump"
                          aria-current={
                            i === highlightIndex ? "true" : undefined
                          }
                          onClick={() => moveHighlight(i)}
                        >
                          <span>{t.file}</span>
                          <strong>
                            Line{t.end === t.start ? "" : "s"} {t.start}
                            {t.end === t.start ? "" : `–${t.end}`}
                          </strong>
                        </Button>
                        {t.comment && (
                          <div className="annotation-markdown">
                            <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
                              {t.comment}
                            </ReactMarkdown>
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                </>
              )}
            </section>
          )}
          <Collapsible open={selectionOptionsOpen} onOpenChange={setSelectionOptionsOpen} className="sidebar-section">
            <CollapsibleTrigger className="section-trigger">
              Selection options
            </CollapsibleTrigger>
            <CollapsibleContent>
              <p>
                {reviewMode === "signatures"
                  ? "Select signatures with click, Ctrl/Command-click or Shift-click."
                  : "Click the first and last lines, or enter a range."}
              </p>
              {reviewMode === "lines" && (
                <>
                  <div className="range">
                    <label>
                      From
                      <Input
                        type="number"
                        min="1"
                        value={start}
                        disabled={
                          reviewMode === "signatures" || busy || loading
                        }
                        onChange={(e) => setStart(e.target.value)}
                      />
                    </label>
                    <label>
                      To
                      <Input
                        type="number"
                        min="1"
                        value={end}
                        disabled={
                          reviewMode === "signatures" || busy || loading
                        }
                        onChange={(e) => setEnd(e.target.value)}
                      />
                    </label>
                  </div>
                  <div className="copy-actions">
                    <Button
                      variant="outline"
                      disabled={
                        !safeFile || reviewMode !== "lines" || !selection.valid
                      }
                      onClick={() =>
                        copy(
                          `${pathFormatter(path)}:${start}${end && end !== start ? "-" + end : ""}`,
                          "Copied file and lines",
                        )
                      }
                    >
                      Copy path and lines
                    </Button>
                    <Button
                      variant="outline"
                      disabled={
                        !safeFile || reviewMode !== "lines" || !selection.valid
                      }
                      onClick={onCopyReviewLink || (() =>
                        copy(
                          createReviewLink(
                            window.location.href,
                            path,
                            state.baseline.id,
                            [[Number(start), Number(end)]],
                        linkIdentity,
                          ),
                          "Copied review link",
                        )
                      )}
                    >
                      Copy review link
                    </Button>
                  </div>
                </>
              )}
              {reviewMode === "signatures" && onCopyReviewLink && <Button variant="outline" disabled={!selection.valid || !safeFile} onClick={onCopyReviewLink}>Copy review link</Button>}
              <label>
                Recorded by
                <Input
                  value={actor}
                  disabled={busy || loading}
                  onChange={(e) => setActor(e.target.value)}
                />
              </label>
              <label>
                Note <span>(optional)</span>
                <Textarea
                  data-review-note="true"
                  ref={noteInputRef}
                  rows="3"
                  value={note}
                  disabled={busy || loading}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              <Button
                variant="outline"
                className="wide"
                disabled={!selectionReady}
                onClick={() => markSelection("agent")}
              >
                Mark agent accepted
              </Button>
              <Button
                variant="outline"
                className="wide"
                disabled={!selectionReady}
                onClick={() => markSelection("deferred")}
              >
                Defer selection
              </Button>
              <Button
                variant="outline"
                className="wide"
                disabled={!selectionReady}
                onClick={() => markSelection("pending")}
              >
                Return selection to pending
              </Button>
            </CollapsibleContent>
          </Collapsible>
        </TabsContent>
        <TabsContent value="queue">
          {" "}
          <section
            className="staged-section"
            aria-label="Staged personal review"
          >
            <Button
              variant="outline"
              className="range-section-toggle"
              aria-expanded={stagedOpen}
              onClick={() => setStagedOpen(!stagedOpen)}
            >
              <span>{stagedOpen ? "▾" : "▸"} Staged for review</span>
              <span>{currentStaged.length}</span>
            </Button>
            {stagedOpen && (
              <>
                <p>
                  Staged ranges do not count as reviewed until you mark them
                  together.
                </p>
                {staged.length === 0 && <p>No staged ranges yet.</p>}
                {staged.map((item) => (
                  <div className="draft-entry" key={item.id}>
                    <div>
                      <Button
                        variant="outline"
                        className="draft-jump"
                        disabled={item.baseline !== state.baseline?.id}
                        onClick={() => jumpToRange(item)}
                        title={
                          item.baseline !== state.baseline?.id
                            ? "This range belongs to an older baseline"
                            : `Go to ${item.path} lines ${item.start}–${item.end}`
                        }
                      >
                        {item.path.split("/").pop()}:{item.start}
                        {item.start === item.end ? "" : `–${item.end}`}
                      </Button>
                      <Button
                        variant="outline"
                        disabled={busy || loading || needsReload}
                        onClick={() =>
                          stageAction("stage_remove", { id: item.id })
                        }
                        aria-label={`Remove staged ${item.path} lines ${item.start} to ${item.end}`}
                      >
                        Remove
                      </Button>
                    </div>
                    <small title={relativePath(item.path)}>
                      {item.path} · baseline {item.baseline}
                      {item.baseline !== state.baseline?.id
                        ? " · old baseline, cannot mark reviewed"
                        : ""}
                    </small>
                    {item.note && <p>{item.note}</p>}
                  </div>
                ))}
                <Button
                  variant="outline"
                  className="primary wide"
                  disabled={
                    busy || loading || needsReload || currentStaged.length === 0
                  }
                  onClick={() => stageAction("stage_commit")}
                >
                  Mark {currentStaged.length} staged{" "}
                  {currentStaged.length === 1 ? "range" : "ranges"} personally
                  reviewed
                </Button>
              </>
            )}
          </section>
        </TabsContent>
        <TabsContent value="notes">
          {" "}
          <section className="comment-collection" aria-label="Ranges for agent">
            <Button
              variant="outline"
              className="range-section-toggle"
              aria-expanded={rangesOpen}
              onClick={() => setRangesOpen(!rangesOpen)}
            >
              <span>{rangesOpen ? "▾" : "▸"} Ranges for agent</span>
              <span>{comments.length}</span>
            </Button>
            {rangesOpen && (
              <>
                <p>
                  Add selected ranges and optional comments, then copy them
                  together. This does not change review status.
                </p>
                <label>
                  Comment on selection <span>(optional)</span>
                  <Textarea
                    rows="3"
                    value={draftComment}
                    onChange={(e) => setDraftComment(e.target.value)}
                    placeholder="What should the agent look at?"
                  />
                </label>
                <Button
                  variant="outline"
                  className="wide"
                  disabled={
                    !path ||
                    !start ||
                    !end ||
                    Number(start) < 1 ||
                    Number(end) < Number(start) ||
                    Number(end) > lines.length
                  }
                  onClick={addComment}
                >
                  Add range{" "}
                  {start && end
                    ? start === end
                      ? start
                      : `${start}–${end}`
                    : ""}
                </Button>
                {comments.map((entry) => (
                  <div className="draft-entry" key={entry.id}>
                    <div>
                      <Button
                        variant="outline"
                        className="draft-jump"
                        onClick={() => jumpToRange(entry)}
                        title={`Go to ${entry.path} lines ${entry.start}–${entry.end}`}
                      >
                        {entry.path.split("/").pop()}:{entry.start}
                        {entry.start === entry.end ? "" : `–${entry.end}`}
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() =>
                          setComments((previous) =>
                            previous.filter((c) => c.id !== entry.id),
                          )
                        }
                        aria-label={`Remove comment on ${entry.path} lines ${entry.start} to ${entry.end}`}
                      >
                        Remove
                      </Button>
                    </div>
                    <small title={relativePath(entry.path)}>
                      {entry.path} · baseline {entry.baseline ?? entry.snapshot}
                    </small>
                    <Textarea
                      aria-label={`Comment on ${entry.path} lines ${entry.start} to ${entry.end}`}
                      rows="3"
                      value={entry.comment}
                      onChange={(e) =>
                        setComments((previous) =>
                          previous.map((c) =>
                            c.id === entry.id
                              ? { ...c, comment: e.target.value }
                              : c,
                          ),
                        )
                      }
                    />
                  </div>
                ))}
                <Button
                  variant="outline"
                  className="wide"
                  disabled={!comments.length}
                  onClick={() =>
                    copy(
                      formatComments(comments,pathFormatter),
                      "Copied all ranges for agent",
                    )
                  }
                >
                  Copy all ranges ({comments.length})
                </Button>
                {onCopySavedLink && <Button variant="outline" disabled={busy || loading} onClick={()=>{try{onCopySavedLink();}catch(e){copy(e.message,"Could not create saved link");}}}>Copy saved review link</Button>}
              </>
            )}
          </section>
        </TabsContent>
        <TabsContent value="activity">
          {contextEnabled && (
          <section className="context-checks" aria-label="Context checks">
            <div className="context-checks-heading">
              <h3>Context checks</h3>
              <span>{contextPaths.length} remaining</span>
            </div>
            <p>
              {contextPaths.includes(path)
                ? "This file needs a context check."
                : contextPaths.length
                  ? "Navigate to a file needing a context check."
                  : "No context checks remain."}
            </p>
            <div className="context-navigation">
              <Button
                variant="outline"
                disabled={!contextNavigationReady || !contextPosition.previous}
                onClick={() => navigateContext(contextPosition.previous)}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                disabled={!contextNavigationReady || !contextPosition.next}
                onClick={() => navigateContext(contextPosition.next)}
              >
                Next
              </Button>
            </div>
            <Button
              variant="outline"
              className="wide"
              onClick={checkContext}
              disabled={
                !safeFile ||
                busy ||
                !contextPaths.includes(path) ||
                !actor.trim()
              }
            >
              Mark current context checked
            </Button>
            <Button
              variant="outline"
              className="wide"
              onClick={checkAllContexts}
              disabled={
                !contextNavigationReady || !contextPaths.length || !actor.trim()
              }
            >
              Mark all context checked
            </Button>
          </section>
          )}
          <Collapsible defaultOpen className="sidebar-section">
            <CollapsibleTrigger className="section-trigger">
              Recent history
            </CollapsibleTrigger>
            <CollapsibleContent>
              {file?.history.length ? (
                file.history.map((e) => (
                  <div className="event" key={e.id}>
                    <b>{e.kind}</b>
                    {e.start != null && e.end != null
                      ? ` · lines ${e.start}–${e.end}`
                      : ""}
                    <small>
                      {e.actor} · {e.created}
                      {e.note ? " · " + e.note : ""}
                    </small>
                  </div>
                ))
              ) : (
                <p>No review actions for this file yet.</p>
              )}
            </CollapsibleContent>
          </Collapsible>
        </TabsContent>
      </Tabs>
    </aside>
  );
}
