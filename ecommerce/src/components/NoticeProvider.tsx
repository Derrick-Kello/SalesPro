"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

type NoticeType = "info" | "error" | "success";
type Notice = { id: number; message: string; type: NoticeType };

const NoticeContext = createContext<{
	notify: (message: string, type?: NoticeType) => void;
} | null>(null);

let nextId = 1;

const NOTICE_STYLES: Record<NoticeType, { accent: string; icon: ReactNode }> = {
	success: {
		accent: "#4a7a5c",
		icon: (
			<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
				<polyline points="20 6 9 17 4 12" />
			</svg>
		),
	},
	error: {
		accent: "#a13a2e",
		icon: (
			<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
				<circle cx="12" cy="12" r="10" />
				<line x1="12" y1="8" x2="12" y2="12" />
				<line x1="12" y1="16" x2="12.01" y2="16" />
			</svg>
		),
	},
	info: {
		accent: "#55565c",
		icon: (
			<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
				<circle cx="12" cy="12" r="10" />
				<line x1="12" y1="16" x2="12" y2="12" />
				<line x1="12" y1="8" x2="12.01" y2="8" />
			</svg>
		),
	},
};

export function NoticeProvider({ children }: { children: ReactNode }) {
	const [items, setItems] = useState<Notice[]>([]);

	const dismiss = useCallback((id: number) => {
		setItems((prev) => prev.filter((n) => n.id !== id));
	}, []);

	const notify = useCallback((message: string, type: NoticeType = "info") => {
		const id = nextId++;
		setItems((prev) => [...prev, { id, message, type }]);
		window.setTimeout(() => dismiss(id), 3200);
	}, [dismiss]);

	const value = useMemo(() => ({ notify }), [notify]);

	return (
		<NoticeContext.Provider value={value}>
			{children}
			<div
				aria-live="polite"
				style={{ position: "fixed", top: 14, right: 14, zIndex: 1200, display: "grid", gap: 8 }}
			>
				{items.map((n) => {
					const { accent, icon } = NOTICE_STYLES[n.type];
					return (
						<div
							key={n.id}
							role="status"
							className="animate-toast-in"
							style={{
								minWidth: 240,
								maxWidth: 360,
								padding: "11px 13px",
								borderRadius: "var(--radius)",
								background: "var(--color-background)",
								border: "1px solid var(--color-border)",
								borderLeft: `3px solid ${accent}`,
								boxShadow: "var(--shadow-lg)",
								fontSize: 13,
								color: "var(--color-foreground)",
							}}
						>
							<div style={{ display: "flex", alignItems: "start", gap: 10 }}>
								<span
									aria-hidden
									style={{
										display: "grid",
										placeItems: "center",
										width: 22,
										height: 22,
										flexShrink: 0,
										borderRadius: 999,
										background: `color-mix(in oklab, ${accent} 12%, transparent)`,
										color: accent,
									}}
								>
									{icon}
								</span>
								<div style={{ flex: 1, paddingTop: 2 }}>{n.message}</div>
								<button
									type="button"
									onClick={() => dismiss(n.id)}
									style={{
										border: "none",
										background: "transparent",
										cursor: "pointer",
										color: "var(--color-muted)",
										fontSize: 16,
										lineHeight: 1,
										padding: 2,
									}}
									aria-label="Dismiss"
								>
									×
								</button>
							</div>
						</div>
					);
				})}
			</div>
		</NoticeContext.Provider>
	);
}

export function useNotice() {
	const ctx = useContext(NoticeContext);
	if (!ctx) throw new Error("useNotice() must be used inside NoticeProvider");
	return ctx;
}
