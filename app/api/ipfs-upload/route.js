import axios from "axios";
import FormData from "form-data";
import mysql from "mysql2/promise";

export async function POST(req) {

  const formData = await req.formData();

  const file = formData.get("file");
  const node_role = formData.get("node_role");
  const node_id = formData.get("node_id");
  const document_type = formData.get("document_type");

  const buffer = Buffer.from(await file.arrayBuffer());

  const data = new FormData();
  data.append("file", buffer, file.name);

  const response = await axios.post(
    "https://api.pinata.cloud/pinning/pinFileToIPFS",
    data,
    {
      headers: {
        "Content-Type": `multipart/form-data; boundary=${data._boundary}`,
        pinata_api_key: process.env.PINATA_API_KEY,
        pinata_secret_api_key: process.env.PINATA_SECRET_API_KEY,
      },
    }
  );

  const ipfsHash = response.data.IpfsHash;

  const connection = await mysql.createConnection({
    host: "localhost",
    user: "root",
    password: "",
    database: "subsidy_system",
  });

  await connection.execute(
    `INSERT INTO node_documents
     (node_role,node_id,document_type,ipfs_hash)
     VALUES (?,?,?,?)`,
    [node_role, node_id, document_type, ipfsHash]
  );

  await connection.end();

  // return Response.json({
  //   success: true,
  //   hash: ipfsHash
  // });
  return new Response(
    JSON.stringify({
      success: true,
      cid: cid
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" }
    }
  );
}

