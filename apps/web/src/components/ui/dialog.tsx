import * as Dialog from "@radix-ui/react-dialog";
import { useRef, type ReactNode } from "react";

export function StudioDialog({title,description,locked,onClose,children}:{title:string;description?:string;locked:boolean;onClose:()=>void;children:ReactNode}){
  const trigger=useRef(document.activeElement);
  return <Dialog.Root open onOpenChange={open=>{if(!open && !locked)onClose();}}>
    <Dialog.Portal><Dialog.Overlay className="ui-scrim"/><Dialog.Content className="ui-dialog"
      {...(!description && {"aria-describedby":undefined})}
      onCloseAutoFocus={e=>{if(trigger.current instanceof HTMLElement && trigger.current.isConnected){e.preventDefault();trigger.current.focus();}}}>
      <Dialog.Title className="ui-dialog-title">{title}</Dialog.Title>
      {description && <Dialog.Description className="ui-dialog-description">{description}</Dialog.Description>}
      {children}
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
