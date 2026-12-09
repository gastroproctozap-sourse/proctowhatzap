"use client";

import { useEffect } from "react";

export function UpdateChecker({ enabled }: { enabled: boolean }) {
    useEffect(() => {
        if (!enabled) return;

        const checkUpdates = async () => {
            try {
                const res = await fetch('/api/system/check-updates', { method: 'POST' });
                const json = await res.json();
                console.log("UpdateChecker: Result", json);
            } catch (error) {
                console.error("UpdateChecker: Failed", error);
            }
        };

        checkUpdates();
    }, [enabled]);

    return null; // Invisible component
}
