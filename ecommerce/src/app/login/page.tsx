"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useBranch } from "@/components/BranchProvider";
import { PasswordField } from "@/components/PasswordField";

export default function LoginPage() {
	return (
		<Suspense fallback={<div className="mx-auto max-w-md p-10 text-center text-muted-brand">Loading…</div>}>
			<LoginInner />
		</Suspense>
	);
}

function LoginInner() {
	const router = useRouter();
	const params = useSearchParams();
	const next = params.get("next") || "/products";
	const { login, isAuthenticated } = useAuth();
	const { profile } = useBranch();
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!isAuthenticated) return;
		router.replace(next);
	}, [isAuthenticated, router, next]);

	if (isAuthenticated) return null;

	function onSubmit(e: React.FormEvent) {
		e.preventDefault();
		setError(null);
		const res = login({ email, password });
		if (!res.ok) {
			setError(res.error || "Could not log in.");
			return;
		}
		router.push(next);
	}

	return (
		<section className="mx-auto max-w-md px-5 py-16 animate-fade-up">
			<div className="text-center mb-8">
				<span
					aria-hidden
					className="inline-grid place-items-center w-12 h-12 mb-4 font-display font-medium text-lg border"
					style={{
						borderColor: "var(--color-foreground)",
						color: "var(--color-foreground)",
						borderRadius: "var(--radius)",
					}}
				>
					{profile.logoMark}
				</span>
				<h1 className="font-display text-3xl font-medium mb-2">Welcome back</h1>
				<p className="text-sm text-muted-brand">
					Log in to {profile.displayName} to restore your bag and keep shopping.
				</p>
			</div>
			<form onSubmit={onSubmit} className="card-elevated p-6 flex flex-col gap-4">
				<Field
					label="Email"
					type="email"
					value={email}
					onChange={setEmail}
					autoComplete="email"
				/>
				<PasswordField
					label="Password"
					value={password}
					onChange={setPassword}
					autoComplete="current-password"
				/>
				{error && (
					<p role="alert" className="text-sm" style={{ color: "#a13a2e" }}>
						{error}
					</p>
				)}
				<button type="submit" className="btn-brand justify-center">Log in</button>
				<p className="text-sm text-muted-brand text-center">
					New here?{" "}
					<Link
						className="font-medium underline underline-offset-2"
						style={{ color: "var(--color-foreground)" }}
						href={`/signup?next=${encodeURIComponent(next)}`}
					>
						Create account
					</Link>
				</p>
			</form>
		</section>
	);
}

function Field({
	label,
	value,
	onChange,
	type = "text",
	autoComplete,
}: {
	label: string;
	value: string;
	onChange: (v: string) => void;
	type?: string;
	autoComplete?: string;
}) {
	return (
		<label className="flex flex-col gap-1">
			<span className="text-xs font-medium text-muted-brand">{label}</span>
			<input
				type={type}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				autoComplete={autoComplete}
				className="input-brand"
			/>
		</label>
	);
}
