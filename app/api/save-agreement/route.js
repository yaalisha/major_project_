import mysql from "mysql2/promise";

export async function POST(req) {
  try {

    const body = await req.json();

    const connection = await mysql.createConnection({
      host: "localhost",
      user: "root",
      password: "",
      database: "subsidy_system",
    });

    await connection.execute(
      `INSERT INTO agreements (application_id, agreed, agreed_at)
       VALUES (?, ?, NOW())`,
      [body.application_id, true]
    );

    await connection.end();

    return Response.json({
      success: true
    });

  } catch (error) {

    console.error(error);

    return Response.json({
      success: false,
      error: error.message
    });

  }
}