// Creates the tables in your LOCAL database. It never touches Cloudflare.
// Run it with: bun run db:local
import { readdirSync, readFileSync } from 'node:fs'
import { Miniflare } from 'miniflare' // the simulator that `cf dev` uses

const simulator = new Miniflare({
    resourcePersistencePath: '.cloudflare/state/v3', // where `cf dev` keeps its data
    workers: [
        {
            config: {
                // the same names as in cloudflare.config.ts, so we open the same database
                name: 'fluency-flix-beta',
                compatibilityDate: '2026-12-17',
                env: { DB: { type: 'd1' } },
                // an empty Worker: we only need its database
                manifest: {
                    mainModule: 'empty.js',
                    modules: { 'empty.js': { type: 'esm', contents: 'export default {}' } },
                },
            },
        },
    ],
})

try {
    const db = await simulator.getD1Database('DB')

    // the same list that `cf d1 migrations` keeps, so each file runs only once
    await db
        .prepare(
            `CREATE TABLE IF NOT EXISTS d1_migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE,
        applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`,
        )
        .run()

    const files = readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()

    for (const name of files) {
        const done = await db.prepare('SELECT id FROM d1_migrations WHERE name = ?').bind(name).first()
        if (done) {
            console.log(`${name}: already done`)
            continue
        }

        // remove comments, then split the file into statements
        const statements = readFileSync(`migrations/${name}`, 'utf8')
            .replace(/--.*$/gm, '')
            .split(';')
            .map((sql) => sql.trim())
            .filter(Boolean)

        // a batch is all or nothing: if one statement fails, none are saved
        await db.batch([
            ...statements.map((sql) => db.prepare(sql)),
            db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(name),
        ])
        console.log(`${name}: created`)
    }
} finally {
    await simulator.dispose()
}