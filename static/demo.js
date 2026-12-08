const titles = [
  ["Severance", "episode", 48], ["The Bear", "episode", 29], ["Andor", "episode", 44],
  ["Dune: Part Two", "movie", 166], ["Slow Horses", "episode", 46],
  ["The Grand Budapest Hotel", "movie", 100], ["Silo", "episode", 50],
  ["Perfect Days", "movie", 124], ["The Wild Robot", "movie", 102],
];
export const demoUsers = ["Alex Morgan", "Sam Rivera", "Jordan Lee"];
export function demoPosterStyles(variable) {
  const images = /* EMBED_SAMPLE_COVERS */ {};
  const rules = [];
  for (const [title, type] of titles) {
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    if (images[slug]) rules.push(variable(title,type) + ":url('data:image/webp;base64," + images[slug] + "')");
  }
  return ":root{" + rules.join(";") + "}";
}
export function demoReport(user) {
  const last = new Date().setHours(0,0,0,0);
  const historyDays = [260, 540, 729][user] ?? 729;
  const first = Math.max(new Date(2024,11,14).getTime(), last - historyDays * 86400000);
  const plays = Array.from({length: 132 - user * 7}, (_, id) => {
    const [group, type, mins] = titles[(id + (id % 7 === 0 ? 3 : 0) + user) % titles.length];
    return {id, group, type, season: 1, episode:id % 10 + 1, runtime: mins*60, title: type === "episode" ? `${group} · Episode ${id % 10 + 1}` : group,
      at: Math.floor((first + (last - first) * ((id * 37 % 137) / 137)) / 1000),
      streamKbps: id % 9 ? 1800 + (id % 8) * 500 : null, seconds: id === 9 ? mins*180 : mins * 60 - id % 14 * 36, device: ["Apple TV", "iOS", "Web"][id % 3]};
  }).sort((a,b) => b.at - a.at);
  const sizes = [88.4, 37.2, 41.6, 23.8, 31.4, 8.2, 27.5, 13.6, 0];
  const requests = titles.flatMap(([title, type], id) => {
    if (user !== 0 && id % 3 === user) return [];
    const bytes = Math.round(sizes[id] * 1e9);
    return {id, title, type: type === "movie" ? "Movie" : "TV series",
      seasons: type === "movie" ? [] : id === 0 ? [1, 2] : [1],
      date: new Date(Math.max(first,last - (titles.length - id) * 32 * 86400000)).toISOString(), is4k: id === 2,
      status: bytes ? "Completed" : "Pending",
      files: bytes ? [{id: "demo:" + id, bytes, episodes:type==="episode" ? Array.from({length:id===0?20:10},(_,n)=>[1+Math.floor(n/10),1+n%10]) : undefined}] : [], note: bytes ? "Files matched" : "No files in library"};
  });
  return {plays, requests};
}
