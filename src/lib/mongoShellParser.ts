import { parse, type Expression } from "acorn";

// Interpret only data literals and explicitly supported shell constructors.
export function parseMongoShell(input: string): unknown {
  if (input.length > 1_000_000) throw new Error("MongoDB query is too large");
  const program = parse(`(${input}\n)`, { ecmaVersion: "latest" });
  const statement = program.body[0];
  if (program.body.length !== 1 || statement.type !== "ExpressionStatement") throw new Error("Expected one expression");

  const visit = (node: Expression, depth: number): unknown => {
    if (depth > 128) throw new Error("MongoDB query is too deeply nested");
    const next = (child: Expression) => visit(child, depth + 1);
    switch (node.type) {
      case "Literal":
        if (node.regex) return { $regex: node.regex.pattern || "(?:)", $options: node.regex.flags };
        if (typeof node.value === "bigint" || typeof node.value === "undefined" || (typeof node.value === "number" && !Number.isFinite(node.value))) throw new Error("Unsupported literal");
        return node.value;
      case "UnaryExpression": {
        if (node.operator !== "+" && node.operator !== "-") throw new Error("Unsupported unary expression");
        const value = next(node.argument);
        if (typeof value !== "number") throw new Error("Expected a number");
        return node.operator === "-" ? -value : value;
      }
      case "ArrayExpression":
        return node.elements.map((item) => {
          if (!item || item.type === "SpreadElement") throw new Error("Unsupported array element");
          return next(item);
        });
      case "ObjectExpression":
        return Object.fromEntries(node.properties.map((property) => {
          if (property.type !== "Property" || property.kind !== "init" || property.computed || property.method || property.shorthand) throw new Error("Unsupported object property");
          const key = property.key.type === "Identifier" ? property.key.name : property.key.type === "Literal" && (typeof property.key.value === "string" || typeof property.key.value === "number") ? String(property.key.value) : null;
          if (key === null) throw new Error("Unsupported object key");
          return [key, next(property.value)];
        }));
      case "CallExpression":
      case "NewExpression": {
        if (node.callee.type !== "Identifier" || node.arguments.some((arg) => arg.type === "SpreadElement")) throw new Error("Unsupported constructor");
        const args = node.arguments.map((arg) => {
          if (arg.type === "SpreadElement") throw new Error("Unsupported argument");
          return next(arg);
        });
        const name = node.callee.name;
        const singleString = () => {
          if (args.length !== 1 || typeof args[0] !== "string") throw new Error(`${name} expects one string`);
          return args[0];
        };
        const singleScalar = () => {
          if (args.length !== 1 || (typeof args[0] !== "string" && typeof args[0] !== "number")) throw new Error(`${name} expects one number or string`);
          return String(args[0]);
        };
        switch (name) {
          case "ObjectId": return { $oid: singleString() };
          case "ISODate":
          case "Date": {
            if (args.length === 0) return { $date: new Date().toISOString() };
            if (args.length !== 1) throw new Error(`${name} expects zero or one date argument`);
            const value = args[0];
            if (typeof value === "string") return { $date: name === "Date" ? new Date(value).toISOString() : value };
            if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 8.64e15) return { $date: Math.trunc(value) };
            if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && typeof (value as Record<string, unknown>).$numberLong === "string" && /^[+-]?\d+$/.test((value as Record<string, string>).$numberLong)) return { $date: value };
            throw new Error(`Invalid ${name} argument`);
          }
          case "UUID": return { $uuid: singleString() };
          case "NumberInt": {
            const value = Number(singleScalar());
            if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647) throw new Error("Invalid NumberInt");
            return value;
          }
          case "NumberLong": {
            let value = singleScalar();
            const argument = node.arguments[0];
            if (argument.type === "Literal" && typeof argument.value === "number") value = argument.raw ?? value;
            if (argument.type === "UnaryExpression" && (argument.operator === "-" || argument.operator === "+") && argument.argument.type === "Literal" && typeof argument.argument.value === "number") value = argument.operator + argument.argument.raw;
            if (!/^[+-]?\d+$/.test(value)) throw new Error("Invalid NumberLong");
            return { $numberLong: value };
          }
          case "NumberDecimal":
          case "Decimal128": return { $numberDecimal: singleScalar() };
          case "Double": return { $numberDouble: singleScalar() };
          case "MinKey":
          case "MaxKey":
            if (args.length) throw new Error(`${name} expects no arguments`);
            return name === "MinKey" ? { $minKey: 1 } : { $maxKey: 1 };
          case "BinData":
            if (args.length !== 2 || typeof args[0] !== "number" || !Number.isInteger(args[0]) || args[0] < 0 || args[0] > 255 || typeof args[1] !== "string") throw new Error("Invalid BinData");
            return { $binary: { base64: args[1], subType: args[0].toString(16).padStart(2, "0") } };
          case "Timestamp":
            if (args.length !== 2 || !args.every((arg) => typeof arg === "number" && Number.isInteger(arg) && arg >= 0 && arg <= 0xffffffff)) throw new Error("Invalid Timestamp");
            return { $timestamp: { t: args[0], i: args[1] } };
          case "RegExp": {
            if (args.length < 1 || args.length > 2 || typeof args[0] !== "string" || (args.length === 2 && typeof args[1] !== "string")) throw new Error("Invalid RegExp");
            const regex = new RegExp(args[0], args[1] as string | undefined);
            return { $regex: regex.source, $options: regex.flags };
          }
          default: throw new Error(`Unsupported constructor: ${name}`);
        }
      }
      default: throw new Error(`Unsupported expression: ${node.type}`);
    }
  };
  return visit(statement.expression, 0);
}
