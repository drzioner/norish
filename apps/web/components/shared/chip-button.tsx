"use client";

import type { ComponentProps } from "react";
import { Chip } from "@heroui/react";
import { twMerge } from "tailwind-merge";

type ChipButtonProps = Omit<ComponentProps<typeof Chip<"button">>, "render" | "type">;

/** A Chip that is pressed rather than read: a filter, a pick, a timer. */
// On a touch screen a chip is at least 44px tall, whatever height its caller sets.
export function ChipButton({ className, ...props }: ChipButtonProps) {
  return (
    <Chip<"button">
      {...props}
      className={twMerge("pointer-coarse:min-h-11", className)}
      render={(chip) => <button {...chip} />}
      type="button"
    />
  );
}
