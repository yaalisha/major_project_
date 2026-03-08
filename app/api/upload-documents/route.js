import axios from "axios";
import FormData from "form-data";
import mysql from "mysql2/promise";

export async function POST(req) {
    try {
        const formData = await req.formData();

        const file = formData.get("file");
        const application_id = formData.get("application_id");
        const doc_type = formData.get("doc_type");

        const buffer = Buffer.from(await file.arrayBuffer());

        const data = new FormData();
        data.append("file", buffer, file.name);

        const response = await axios.post(
            "https://api.pinata.cloud/pinning/pinFileToIPFS",
            data,
            {
                maxBodyLength: "Infinity",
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
            `INSERT INTO documents (application_id, doc_type, file_reference)
       VALUES (?, ?, ?)`,
            [application_id, doc_type, ipfsHash]
        );

        await connection.end();

        return Response.json({
            success: true,
            hash: ipfsHash
        });

    } catch (error) {
        console.error(error);

        return Response.json({
            success: false,
            error: error.message
        });
    }
}