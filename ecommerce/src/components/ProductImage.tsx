// Lightweight illustrated tile used as a product placeholder. The POS doesn't
// store images yet, so we generate a deterministic tonal tile + serif monogram
// from the product name so the grid still looks intentional rather than empty.
//
// Palette is strictly neutral — warm and cool paper tones only — so the grid
// reads as one composed collection instead of a patchwork of colors.

interface Props {
	name: string;
	category: string;
	className?: string;
}

const TONES: [string, string][] = [
	["#efece6", "#5c554b"],
	["#e9e7e2", "#4e4b45"],
	["#f1eee9", "#6b6257"],
	["#e6e4e0", "#514f4b"],
	["#edeae3", "#5f5648"],
	["#e8e6e3", "#55534f"],
	["#f0ede7", "#665e51"],
	["#eae8e4", "#4b4946"],
];

function hashString(s: string) {
	let h = 0;
	for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
	return Math.abs(h);
}

export function ProductImage({ name, category, className }: Props) {
	const seed = hashString(`${name}|${category}`);
	const [paper, ink] = TONES[seed % TONES.length];
	const angle = 150 + (seed % 40); // deterministic, barely-there variety
	const initials = name
		.split(/\s+/)
		.slice(0, 2)
		.map((w) => w[0])
		.join("")
		.toUpperCase()
		.slice(0, 2) || "·";

	return (
		<div
			className={`relative overflow-hidden ${className || ""}`}
			style={{
				background: `linear-gradient(${angle}deg, ${paper}, color-mix(in oklab, ${paper} 82%, ${ink}))`,
				borderRadius: "var(--radius)",
			}}
		>
			<div
				className="absolute inset-0 flex items-center justify-center font-display select-none"
				style={{
					fontSize: "clamp(2rem, 6vw, 3.2rem)",
					fontWeight: 500,
					color: `color-mix(in oklab, ${ink} 55%, ${paper})`,
					letterSpacing: "0.02em",
				}}
			>
				{initials}
			</div>
			{category && (
				<div
					className="absolute bottom-2.5 left-2.5 label-micro"
					style={{ color: `color-mix(in oklab, ${ink} 70%, ${paper})`, fontSize: "0.58rem" }}
				>
					{category}
				</div>
			)}
		</div>
	);
}
