// nodebb-plugin-game-server-query
// query.js

const { GameDig } = require('gamedig')

process.on('message', async (servers) => {
  // Query servers async.
  let results = await Promise.all(servers.map(async (server) => {
    let result

    try {
      result = await GameDig.query(server)
    } catch (err) {
      result = err
      // console.log(err)
    }

    result.key = server.key

    return result
  }, []))

  // Reduce results to a db object.
  results = results.reduce((results, result) => {
    const packVersion = String(result.name || '').replace(/\u00A7/g, '').replace(/(�[\d|A-Z|a-z])|Stonebound|\n/g, "");

    result.name = packVersion 
    results[result.key] = JSON.stringify(result)

    return results
  }, {})

  // Send results back for storage in the db.
  process.send(results)
})
