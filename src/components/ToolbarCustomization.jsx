import React, { useEffect, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "./ui/button";
import { DEFAULT_PINNED, moveToolbarAction } from "./toolbar-preferences.js";

export default function ToolbarCustomization({ open, onOpenChange, pinned, actions, onSave, finalFocus }) {
  const [draft, setDraft] = useState(pinned);
  const [saveError, setSaveError] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) { setDraft(pinned); setSaveError(false); } }, [open]);
  const visibleIds = new Set(actions.map((action) => action.id));
  const ordered = [...draft.filter((id) => visibleIds.has(id)), ...actions.map((action) => action.id).filter((id) => !draft.includes(id))];
  const byId = Object.fromEntries(actions.map((action) => [action.id, action]));
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Backdrop className="toolbar-dialog-backdrop" />
      <Dialog.Popup className="toolbar-dialog" finalFocus={finalFocus} onKeyDown={event=>{if(event.key==="Escape"){event.preventDefault();event.stopPropagation();onOpenChange(false);}}}>
        <Dialog.Title className="toolbar-dialog-title">Customize toolbar</Dialog.Title>
        <Dialog.Description className="toolbar-dialog-description">Choose and order the actions shown in the toolbar. Other actions stay in More. Preferences are saved for this project.</Dialog.Description>
        <div className="toolbar-dialog-heading">Shown in toolbar</div>
        <div className="toolbar-dialog-list">
          {ordered.map((id) => {
            const action = byId[id];
            const checked = draft.includes(id);
            const visiblePinned = draft.filter((item) => visibleIds.has(item));
            const position = visiblePinned.indexOf(id);
            const move = (direction) => {
              const neighbor = visiblePinned[position + direction];
              if (!neighbor) return;
              const reordered = moveToolbarAction(visiblePinned, id, direction);
              let index = 0;
              setDraft(draft.map((item) => visibleIds.has(item) ? reordered[index++] : item));
            };
            return <div className="toolbar-dialog-row" key={id}>
              <label><input type="checkbox" checked={checked} onChange={() => setDraft(checked ? draft.filter((item) => item !== id) : [...draft, id])} /> <action.icon size={16} aria-hidden="true" /> <span>{action.label}</span></label>
              <div className="toolbar-dialog-order">
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${action.label} up`} disabled={!checked || position === 0} onClick={() => move(-1)}><ArrowUp size={16} /></Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${action.label} down`} disabled={!checked || position === visiblePinned.length - 1} onClick={() => move(1)}><ArrowDown size={16} /></Button>
              </div>
            </div>;
          })}
        </div>
        {saveError && <p className="toolbar-dialog-error" role="alert">Could not save preferences. Please try again.</p>}
        <div className="toolbar-dialog-footer">
          <Button type="button" variant="ghost" onClick={() => setDraft([...DEFAULT_PINNED])}>Reset defaults</Button>
          <div><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button> <Button type="button" disabled={saving} onClick={async () => { setSaving(true); setSaveError(false); try { if (await onSave?.(draft)) onOpenChange(false); else setSaveError(true); } catch { setSaveError(true); } finally { setSaving(false); } }}>Save</Button></div>
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}
