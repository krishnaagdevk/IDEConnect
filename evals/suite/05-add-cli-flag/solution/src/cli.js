const args = process.argv.slice(2);
const [name = "world"] = args.filter((a) => a !== "--upper");
const text = `Hello, ${name}`;
console.log(args.includes("--upper") ? text.toUpperCase() : text);
