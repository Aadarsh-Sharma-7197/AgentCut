import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

// shadcn/ui Button and Input, styled with AgentCut's existing CSS tokens.
const buttonVariants = cva("ui-button", {
  variants: {
    variant: {default:"ui-primary",outline:"ui-outline",ghost:"ui-ghost",destructive:"ui-destructive"},
    size: {default:"ui-default",sm:"ui-small",icon:"ui-icon"}
  }, defaultVariants:{variant:"default",size:"default"}
});
interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {asChild?:boolean}
export const Button=forwardRef<HTMLButtonElement,ButtonProps>(function Button({asChild,variant,size,className,...props},ref){
  const Component=asChild ? Slot : "button";
  return <Component ref={ref} data-slot="button" className={buttonVariants({variant,size,className})} {...props}/>;
});
export const Input=forwardRef<HTMLInputElement,InputHTMLAttributes<HTMLInputElement>>(function Input({className="",...props},ref){
  return <input ref={ref} data-slot="input" className={"ui-input "+className} {...props}/>;
});
