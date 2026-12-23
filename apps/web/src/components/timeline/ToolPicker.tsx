import * as Menu from "@radix-ui/react-dropdown-menu";
import { AudioLines, Captions, Check, ChevronDown, Film, FolderOpen, Layers, SlidersHorizontal, Sparkles, WandSparkles, Blend } from "lucide-react";
import { Button } from "../ui/controls";

const tools=[
  ["agent","Edit agent",Sparkles],["graphics","Motion graphics",Layers],["source","Source tools",FolderOpen],["generate","Generate B-roll",Film],
  ["captions","Caption studio",Captions],["effects","Clip effects",WandSparkles],["cut","Cut transition",Blend],
  ["audio","Audio mixer",AudioLines],["inspector","Sequence inspector",SlidersHorizontal]
] as const;
export type EditingTool=typeof tools[number][0];
export function ToolPicker({value,onChange}:{value:EditingTool;onChange:(value:EditingTool)=>void}){
  const [,label,Icon]=tools.find(([id])=>id===value)!;
  return <Menu.Root><Menu.Trigger asChild><Button variant="ghost" className="tool-picker" aria-label={"Editing tool: "+label}>
    <Icon size={16}/><span>{label}</span><ChevronDown className="tool-chevron" size={14}/></Button></Menu.Trigger>
    <Menu.Portal><Menu.Content className="ui-menu tool-picker-menu" aria-label="Editing tools" align="start" sideOffset={5} collisionPadding={8}>
      <Menu.RadioGroup value={value} onValueChange={id=>onChange(id as EditingTool)}>
        {tools.map(([id,name,Glyph])=><Menu.RadioItem key={id} value={id} textValue={name}><Glyph size={15}/><span>{name}</span><Menu.ItemIndicator className="tool-check"><Check size={14}/></Menu.ItemIndicator></Menu.RadioItem>)}
      </Menu.RadioGroup></Menu.Content></Menu.Portal>
  </Menu.Root>;
}
