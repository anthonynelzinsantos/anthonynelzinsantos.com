#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { loadArchive, writeArchive, report, parseCSV } from "./lib.mjs";

// Where i lived at the time, which never counts as a visit.
const homesOn = (date) => (date < "2004" ? ["Puschendorf", "Langenzenn"] : ["Lyon"]);
// A shorter stop before leaving again is a change of trains, not a visit.
const CONNECTION = 2 * 60 * 60 * 1000;

// Station names lose these, then go through NAMES for the cases that rule misses.
const SUFFIX = /[ -](Hbf|Centraal|Centrale|SBB|TGV|Ville|Matabiau|Guillemins|Viotte|Midi)$/;
const NAMES = {
	"Antwerpen": "Anvers",
	"Barcelona": "Barcelone",
	"Basel": "Bâle",
	"Brugge": "Bruges",
	"Champagne-Ardenne": "Reims",
	"Genova Brignole": "Gênes",
	"Genova Piazza Principe": "Gênes",
	"London St. Pancras": "Londres",
	"Milano": "Milan",
	"Nürnberg": "Nuremberg",
	"Oostende": "Ostende",
	"Ventimiglia": "Vintimille",
};

function cityOf(station) {
	const name = station.replace(/\s*\([^)]*\)/, "").split(" - ")[0].replace(SUFFIX, "");
	return NAMES[name] ?? name.replace(/^(Paris|Lyon|Lille|Marseille|Montpellier|Valence)\b.*/, "$1");
}

const filePath = process.argv[2];
if (!filePath) {
	console.error("Usage: harvest-viaduct.mjs <export.csv>");
	process.exit(1);
}

const rows = parseCSV((await readFile(filePath, "utf8")).replace(/^\uFEFF/, ""));
const header = rows.shift().map((h) => h.trim());
const col = (l, name) => l[header.indexOf(name)]?.trim() ?? "";
for (const name of ["departure_date", "from_station_name", "to_station_name", "distance_km", "mode", "status"]) {
	if (!header.includes(name)) { console.error(`Not a Viaduct export: no ${name} column.`); process.exit(1); }
}

const months = await loadArchive();
const skipped = { planned: 0, undated: 0 };
const trips = [];

for (const l of rows.filter((l) => l.length > 1)) {
	if (col(l, "mode") !== "Train") continue;
	if (col(l, "status") !== "Completed") { skipped.planned++; continue; }
	const date = col(l, "departure_date");
	if (!date) { skipped.undated++; continue; }
	trips.push({
		date,
		leaves: Date.parse(`${date}T${col(l, "departure_time")}`),
		arrives: Date.parse(`${col(l, "arrival_date")}T${col(l, "arrival_time")}`),
		from: cityOf(col(l, "from_station_name")),
		to: cityOf(col(l, "to_station_name")),
		km: Math.round(Number(col(l, "distance_km"))),
	});
}
trips.sort((a, b) => a.date.localeCompare(b.date) || (a.leaves || 0) - (b.leaves || 0));

// The export is the whole history, so it replaces the trips of every month it covers.
const byMonth = new Map();
trips.forEach((trip, i) => {
	const key = trip.date.slice(0, 7);
	const next = trips[i + 1];
	const changing = next && next.from === trip.to && next.leaves - trip.arrives < CONNECTION;
	const city = !homesOn(trip.date).includes(trip.to) && !changing ? trip.to : undefined;
	if (!byMonth.has(key)) byMonth.set(key, []);
	byMonth.get(key).push({ date: trip.date, km: trip.km, city });
});

let updated = 0;
for (const [key, list] of byMonth) {
	const month = months.get(key) ?? {};
	if (JSON.stringify(month.trips) === JSON.stringify(list)) continue;
	month.trips = list;
	months.set(key, month);
	updated++;
}

await writeArchive(months);
report("viaduct", {
	"months updated": updated,
	"planned trips skipped": skipped.planned,
	"undated trips skipped": skipped.undated,
});
