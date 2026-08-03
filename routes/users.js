const express = require("express");
const router = express.Router();
const database = require("../services/database");
const sendMail = require("../services/sendMail");
const supportedSocialMedia = require("../constants/supportedSocialMedia");
const tables = require("../constants/tableNames");
const AppError = require("../utils/appError");
const tokenUtil = require("../utils/token");
const authentication = require("../middlewares/authentication");
const optionalAuthentication = require("../middlewares/optionalAuthentication");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const imageUpload = require("../utils/imageUpload");
const compressImage = require("../utils/compressImage");
const objectDelete = require("../utils/imageDelete");
const roles = require("../constants/roles");
const errorCodes = require('../constants/errorCodes');
const getDateInFormate = require("../utils/getDateInFormate")
const imageDeleteAsync = require("../utils/imageDeleteAsync");
const storedProcedures = require("../constants/storedProcedures");
const { getUserListings } = require("../services/getUserListings");
const ObsClient = require("../utils/eSDK_Storage_OBS_V2.1.4_Node.js/lib/obs");

const filterNonPostRequests = (req, res, next) => {
    if (req.method !== 'POST') {
        return res.status(405).send('Method Not Allowed'); // Return 405 Method Not Allowed for non-POST requests
    }
    next(); // Proceed to the next middleware
};

router.use("/login", filterNonPostRequests);
router.use("/register", filterNonPostRequests);

router.post("/login", async function (req, res, next) {
    const payload = req.body;
    const head = req.headers;
    let sourceAddress = req.headers["x-forwarded-for"]
        ? req.headers["x-forwarded-for"].split(",").shift()
        : req.socket.remoteAddress;
    sourceAddress = sourceAddress.toString().replace("::ffff:", "");

    if (!payload.username && !payload.password) {
        return next(new AppError(`Empty payload sent`, 400, errorCodes.EMPTY_PAYLOAD));
    }

    if (!payload.username) {
        return next(new AppError(`Username is not present`, 400, errorCodes.MISSING_USERNAME));
    }

    if (!payload.password) {
        return next(new AppError(`Password is not present`, 400, errorCodes.MISSING_PASSWORD));
    }

    try {
        const users = await database.get(tables.USER_TABLE, {
            username: payload.username,
            email: payload.username
        }, null, null, null, null, null, null, "OR");

        if (!users || !users.rows || users.rows.length === 0) {
            return next(new AppError(`Invalid username or email`, 401, errorCodes.INVALID_CREDENTIALS));
        }

        const userData = users.rows[0];
        if (!userData.emailVerified) {
            return next(
                new AppError(
                    `Verification email sent to your email id. Please verify first before trying to login.`,
                    401,
                    errorCodes.EMAIL_NOT_VERIFIED
                )
            );
        }

        const correctPassword = await bcrypt.compare(
            payload.password,
            userData.password
        );
        if (!correctPassword) {
            return next(new AppError(`Invalid password`, 401, errorCodes.INVALID_PASSWORD));
        }

        const userMappings = await database.get(
            tables.USER_CITYUSER_MAPPING_TABLE,
            { userId: userData.id },
            "cityId, cityUserId"
        );
        const tokens = tokenUtil.generator({
            userId: userData.id,
            roleId: userData.roleId,
            rememberMe: payload.rememberMe,
        });

        const refreshData = await database.get(tables.REFRESH_TOKENS_TABLE, {
            userId: userData.id,
        });
        if (refreshData.rows.length > 0) {
            const tokensToDelete = refreshData.rows.filter(token =>
                token.sourceAddress === sourceAddress &&
                (token.browser === head.browsername || (!token.browser && !head.browsername)) &&
                (token.device === head.devicetype || (!token.device && !head.devicetype)));

            if (tokensToDelete.length > 0) {
                await database.deleteData(tables.REFRESH_TOKENS_TABLE, {
                    id: tokensToDelete.map(t => t.id),
                });
            }
        }
        const insertionData = {
            userId: userData.id,
            sourceAddress,
            refreshToken: tokens.refreshToken,
            browser: head.browsername,
            device: head.devicetype,
        };

        await database.create(tables.REFRESH_TOKENS_TABLE, insertionData);
        return res.status(200).json({
            status: "success",
            data: {
                cityUsers: userMappings.rows ?? [],
                userId: userData.id,
                accessToken: tokens.accessToken,
                refreshToken: tokens.refreshToken,
            },
        });
    } catch (err) {
        return next(new AppError(err, 500));
    }
});

router.post("/register", async function (req, res, next) {
    const payload = req.body;
    const insertionData = {};
    if (!payload) {
        return next(new AppError(`Empty payload sent`, 400, errorCodes.EMPTY_PAYLOAD));
    }
    const language = payload.language || "de";
    if (language !== "en" && language !== "de") {
        return next(new AppError(`Incorrect language given`, 400, errorCodes.INVALID_LANGUAGE));
    }
    if (!payload.username) {
        return next(new AppError(`Username is not present`, 400, errorCodes.MISSING_USERNAME));
    } else {
        if (payload.username.length > 40) {
            return next(new AppError(`Username too long. Maximum 40 characters allowed.`, 400, errorCodes.INVALID_USERNAME));
        }
        try {
            const response = await database.get(tables.USER_TABLE, {
                username: payload.username,
            });
            const data = response.rows;
            if (data && data.length > 0) {
                return next(
                    new AppError(
                        `User with username '${payload.username}' already exists`,
                        400,
                        errorCodes.USER_ALREADY_EXISTS
                    )
                );
            }
            if (/\s/.test(payload.username) || /^_/.test(payload.username) || /^[^a-z_]/.test(payload.username)) {
                return next(
                    new AppError(
                        `Username '${payload.username}' is not valid`,
                        400,
                        errorCodes.INVALID_USERNAME
                    )
                );
            }
        } catch (err) {
            return next(new AppError(err));
        }
        insertionData.username = payload.username;
    }
    if (!payload.email) {
        return next(new AppError(`Email is not present`, 400, errorCodes.MISSING_EMAIL));
    } else {
        try {
            const response = await database.get(tables.USER_TABLE, {
                email: payload.email,
            });
            const data = response.rows;
            if (data && data.length > 0) {
                return next(
                    new AppError(
                        `User with email '${payload.email}' is already registered`,
                        400,
                        errorCodes.EMAIL_ALREADY_EXISTS
                    )
                );
            }
        } catch (err) {
            return next(new AppError(err));
        }
        insertionData.email = payload.email;
    }

    insertionData.roleId = roles["Content Creator"];

    if (!payload.firstname) {
        return next(new AppError(`Firstname is not present`, 400, errorCodes.MISSING_FIRSTNAME));
    } else {
        if (payload.firstname.length > 40) {
            return next(new AppError(`Firstname too long. Maximum 40 characters allowed`, 400, errorCodes.INVALID_CREDENTIALS));
        }
        insertionData.firstname = payload.firstname;
    }

    if (!payload.lastname) {
        return next(new AppError(`Lastname is not present`, 400, errorCodes.MISSING_LASTNAME));
    } else {
        if (payload.lastname.length > 40) {
            return next(new AppError(`Lastname too long. Maximum 40 characters allowed`, 400, errorCodes.INVALID_CREDENTIALS));
        }
        insertionData.lastname = payload.lastname;
    }

    if (!payload.password) {
        return next(new AppError(`Password is not present`, 400, errorCodes.MISSING_PASSWORD));
    } else {
        if (payload.password.length > 64) {
            return next(new AppError(`Password too long. Maximum 64 characters allowed.`, 400, errorCodes.INVALID_PASSWORD));
        }
        const re = /^\S{8,}$/;
        if (!re.test(payload.password)) {
            return next(new AppError(`Invalid Password. `, 400, errorCodes.INVALID_PASSWORD));
        } else {
            insertionData.password = await bcrypt.hash(
                payload.password,
                Number(process.env.SALT)
            );
        }

    }

    if (payload.email) {
        insertionData.email = payload.email;
    }

    if (payload.phoneNumber) {
        const re = /^\(?([0-9]{3})\)?[-. ]?([0-9]{3})[-. ]?([0-9]{4})$/;
        if (!re.test(payload.phoneNumber))
            return next(new AppError("Phone number is not valid"));
        insertionData.website = payload.website;
    }

    if (payload.description) {
        if (payload.description.length > 255) {
            return next(
                new AppError(
                    `Length of Description cannot exceed 255 characters`,
                    400
                )
            );
        }
        insertionData.description = payload.description;
    }

    if (payload.website) {
        insertionData.website = payload.website;
    }
    if (payload.socialMedia) {
        try {
            const socialMediaList = payload.socialMedia;
            Object.keys(socialMediaList).forEach((socialMedia) => {
                if (!supportedSocialMedia.includes(socialMedia)) {
                    return next(
                        new AppError(
                            `Unsupported social media '${socialMedia}'`,
                            400
                        )
                    );
                }

                if (
                    typeof socialMediaList[socialMedia] !== "string" ||
                    !socialMediaList[socialMedia].includes(
                        socialMedia.toLowerCase()
                    )
                ) {
                    return next(
                        new AppError(
                            `Invalid input given for social media '${socialMedia}' `,
                            400
                        )
                    );
                }
            });
            insertionData.socialMedia = JSON.stringify(socialMediaList);
        } catch (e) {
            return next(
                new AppError(`Invalid input given for social media`, 400)
            );
        }
    }

    try {
        const response = await database.create(
            tables.USER_TABLE,
            insertionData
        );
        const userId = response.id;
        const now = new Date();
        now.setHours(now.getHours() + 24);
        const token = crypto.randomBytes(32).toString("hex");
        const tokenData = {
            userId,
            token,
            expiresAt: getDateInFormate(now),
        };
        await database.create(tables.VERIFICATION_TOKENS_TABLE, tokenData);
        const verifyEmail = require(`../emailTemplates/${language}/verifyEmail`);
        const { subject, body } = verifyEmail(
            insertionData.firstname,
            insertionData.lastname,
            token,
            userId,
            language
        );
        await sendMail(insertionData.email, subject, null, body);

        return res.status(200).json({
            status: "success",
            id: userId,
        });
    } catch (err) {
        return next(new AppError(err));
    }
});

router.get("/myListings", authentication, async function (req, res, next) {
    const userId = req.userId;
    try {
        const listings = await getUserListings(req, userId);
        if (listings) {
            if (!process.env.IS_LISTING_VIEW_COUNT || process.env.IS_LISTING_VIEW_COUNT === 'False') {
                listings.forEach(listing => delete listing.viewCount);
            }
            return res.status(200).json({
                status: "success",
                data: listings,
            });
        }
        return res.status(200).json({
            status: "success",
            data: [],
        });
    } catch (err) {
        return next(new AppError(err));
    }
})

router.get("/:id", optionalAuthentication, async function (req, res, next) {
    let userId = req.params.id;
    const cityUser = req.query.cityUser === 'true';
    const cityId = req.query.cityId;
    if (isNaN(Number(userId)) || Number(userId) <= 0) {
        next(new AppError(`Invalid UserId ${userId}`, 400));
        return;
    }

    if (cityUser) {
        if (!cityId) {
            return next(new AppError(`City id not given`, 400));
        }

        if (isNaN(Number(cityId)) || Number(cityId) <= 0) {
            next(new AppError(`Invalid cityId ${cityId}`, 400));
            return;
        }

        try {
            const { rows } = await database.get(tables.CITIES_TABLE, {
                id: cityId,
            });
            if (!rows || rows.length === 0) {
                return next(
                    new AppError(`City with id ${cityId} does not exist`, 400)
                );
            }

            const cityUsers = await database.get(
                tables.USER_CITYUSER_MAPPING_TABLE,
                {
                    cityId,
                    cityUserId: userId,
                }
            );
            if (!cityUsers.rows || cityUsers.rows.length === 0) {
                return next(
                    new AppError(
                        `User ${userId} is not found in city ${cityId}`,
                        404
                    )
                );
            }
            userId = cityUsers.rows[0].userId;
        } catch (err) {
            return next(new AppError(err));
        }
    }

    database
        .get(tables.USER_TABLE, { id: userId }, [
            "id",
            "username",
            "socialMedia",
            "email",
            "website",
            "description",
            "image",
            "phoneNumber",
            "firstname",
            "lastname",
            "roleId",
        ])
        .then((response) => {
            const data = response.rows;
            if (!data || data.length === 0) {
                return next(
                    new AppError(`User with id ${userId} does not exist`, 404)
                );
            }
            const userData = data[0];
            if (req.userId !== userData.id) {
                // Obfuscate all fields except 'id', 'username', and 'image'
                userData.email = "***@***.**";
                userData.socialMedia = "hidden";
                userData.website = "hidden";
                userData.description = "hidden";
                userData.phoneNumber = "hidden";
                userData.firstname = "hidden";
                userData.lastname = "hidden";
            }
            res.status(200).json({
                status: "success",
                data: userData
            });
        })
        .catch((err) => {
            return next(new AppError(err));
        });
});

router.patch("/:id", authentication, async function (req, res, next) {
    const id = Number(req.params.id);
    const payload = req.body;
    const updationData = {};

    if (isNaN(id) || id <= 0) {
        next(new AppError(`Invalid UserId ${id}`, 400));
        return;
    }

    if (id !== parseInt(req.userId)) {
        return next(
            new AppError(`You are not allowed to access this resource`, 403)
        );
    }

    const response = await database.get(tables.USER_TABLE, { id });
    if (!response.rows || response.rows.length === 0) {
        return next(new AppError(`User with id ${id} does not exist`, 404));
    }

    const currentUserData = response.rows[0];
    if (payload.username && payload.username !== currentUserData.username) {
        return next(new AppError(`Username cannot be edited`, 400));
    }

    if (payload.email && payload.email !== currentUserData.email) {
        const re =
            /^(([^<>()\[\]\\.,;:\s@"]+(\.[^<>()\[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;
        if (!re.test(payload.email)) {
            return next(new AppError(`Invalid email given`, 400));
        }
        updationData.email = payload.email;
    }

    if (payload.firstname) {
        updationData.firstname = payload.firstname;
    }

    if (payload.newPassword) {
        if (!payload.currentPassword) {
            return next(
                new AppError(
                    `Current password not given to update password`,
                    400
                )
            );
        }
        const currentPasswordCorrect = await bcrypt.compare(payload.currentPassword, currentUserData.password)
        if (!currentPasswordCorrect) {
            return next(new AppError(`Incorrect current password given`, 401, errorCodes.INVALID_PASSWORD));
        }

        const passwordCheck = await bcrypt.compare(
            payload.newPassword,
            currentUserData.password
        );
        if (passwordCheck) {
            return next(new AppError(`New password should not be same as the old password`, 400, errorCodes.SAME_PASSWORD_GIVEN));
        }

        updationData.password = await bcrypt.hash(
            payload.newPassword,
            Number(process.env.SALT)
        );
    }

    if (payload.lastname) {
        updationData.lastname = payload.lastname;
    }

    if (Object.prototype.hasOwnProperty.call(payload, "phoneNumber")) {
        const re = /^(\d{8,15})$/;
        // If the phoneNumber is not an empty string and is invalid, throw an error
        if (payload.phoneNumber !== "" && !re.test(payload.phoneNumber)) {
            return next(new AppError("Phone number is not valid", 400));
        }
        // If phoneNumber is an empty string, set it to null
        updationData.phoneNumber = payload.phoneNumber === "" ? null : payload.phoneNumber;
    }

    if (payload.description) {
        if (payload.description.length > 255) {
            return next(
                new AppError(
                    `Length of Description cannot exceed 255 characters`,
                    400
                )
            );
        }

        updationData.description = payload.description;
    }

    if (payload.website) {
        updationData.website = payload.website;
    }

    if (payload.image || payload.image === "") {
        updationData.image = payload.image;
    }

    if (payload.description) {
        updationData.description = payload.description;
    }

    if (payload.website) {
        updationData.website = payload.website;
    }
    if (payload.socialMedia) {
        const socialMediaList = JSON.parse(payload.socialMedia);
        socialMediaList.forEach((socialMedia) => {
            if (!supportedSocialMedia.includes(Object.keys(socialMedia)[0])) {
                return next(
                    new AppError(
                        `Unsupported social media '${socialMedia}'`,
                        400
                    )
                );
            }

            if (
                typeof socialMedia[Object.keys(socialMedia)[0]] !== "string" ||
                !socialMedia[Object.keys(socialMedia)[0]].includes(
                    Object.values(socialMedia)[0].toLowerCase()
                )
            ) {
                return next(
                    new AppError(
                        `Invalid input given for social '${socialMedia}' `,
                        400
                    )
                );
            }
        });
        updationData.socialMedia = JSON.stringify(socialMediaList);
    }

    if (Object.keys(updationData).length > 0) {
        const cityUserResponse = await database.get(tables.USER_CITYUSER_MAPPING_TABLE, { userId: id });
        try {
            await database.update(tables.USER_TABLE, updationData, { id });
            const cityUserUpdationData = { ...updationData, coreuserId: id };
            delete cityUserUpdationData.password;
            delete cityUserUpdationData.socialMedia;

            for (const element of cityUserResponse.rows) {
                await database.update(tables.USER_TABLE, cityUserUpdationData, { id: element.cityUserId }, element.cityId);
            }

            res.status(200).json({
                status: "success",
            });
        } catch (err) {
            return next(new AppError(err));
        }
    } else {
        return res.status(200).json({
            status: "success",
        });
    }
});

router.delete("/:id", authentication, async function (req, res, next) {
    const userId = parseInt(req.params.id);

    if (isNaN(Number(userId)) || Number(userId) <= 0) {
        next(new AppError(`Invalid UserId ${userId}`, 400));
        return;
    }

    if (userId !== req.userId) {
        return next(
            new AppError(`You are not allowed to access this resource`, 403)
        );
    }

    try {
        let response = await database.get(tables.USER_TABLE, { id: userId });
        const data = response.rows;
        if (data && data.length === 0) {
            return next(new AppError(`User with id ${userId} does not exist`, 404));
        }

        response = await database.get(tables.USER_CITYUSER_MAPPING_TABLE, {
            userId,
        });
        const cityUsers = response.rows;

        const server = process.env.BUCKET_HOST;
        /*
             * Initialize a obs client instance with your account for accessing OBS
             */
        const obs = new ObsClient({
            accessKeyId: process.env.BUCKET_ACCESS_KEY,
            secretAccessKey: process.env.BUCKET_SECRET_KEY,
            server,
        });
        
        const bucketName = process.env.BUCKET_NAME;  
        function listObjectsAsync(params) {
            return new Promise((resolve, reject) => {
                obs.listObjects(params, (err, result) => {
                    if (err) reject(err);
                    else resolve(result);
                });
            });
        }
 
        const resData = await listObjectsAsync({
            Bucket: bucketName,
        });

        const userImageList = resData?.InterfaceResult?.Contents.filter(
            (obj) => obj.Key.includes("user_" + userId)
        ); 
        const filteredImages = userImageList.map((image) => image.Key);

        if (filteredImages.length > 0) {
            await imageDeleteAsync.deleteMultiple(filteredImages);
        }
        for (const cityUser of cityUsers) {
            await database.callStoredProcedure(storedProcedures.DELETE_CITY_USER, [cityUser.cityUserId], cityUser.cityId);
        }
        await database.callStoredProcedure(storedProcedures.DELETE_CORE_USER, [userId]);

        return res.status(200).json({
            status: "success",
        });
    } catch (err) {
        return next(new AppError(err));
    }
});

router.delete(
    "/:id/imageDelete",
    authentication,
    async function (req, res, next) {
        const id = req.params.id;

        if (isNaN(Number(id)) || Number(id) <= 0) {
            next(new AppError(`Invalid UserId ${id}`, 400));
            return;
        }

        try {
            if (parseInt(id) !== parseInt(req.userId)) {
                return next(
                    new AppError(
                        `You are not allowed to access this resource`,
                        403
                    )
                );
            }

            const response = await database.get(tables.USER_TABLE, { id });
            if (!response || !response.rows || response.rows.length === 0) {
                return next(new AppError(`User ${id} does not exist`, 404));
            }

            if (response.rows[0].image === "") {
                throw new AppError(`User ${id} does not have a profile picture to delete`, 400);
            }

            const onSucccess = async () => {
                const updationData = {};
                updationData.image = "";

                await database.update(tables.USER_TABLE, updationData, { id });
                return res.status(200).json({
                    status: "success",
                });
            };
            const onFail = (err) => {
                return next(
                    new AppError("Image Delete failed with Error Code: " + err)
                );
            };
            await objectDelete(response.rows[0].image, onSucccess, onFail);
        } catch (err) {
            return next(new AppError(err));
        }
    }
);

router.post(
    "/:id/imageUpload",
    authentication,
    async function (req, res, next) {
        const id = parseInt(req.params.id);

        if (isNaN(Number(id)) || Number(id) <= 0) {
            next(new AppError(`Invalid UserId ${id}`, 400));
            return;
        }
        const { image } = req.files;

        if (!image) {
            next(new AppError(`Image not uploaded`, 400));
            return;
        }

        try {
            if (id !== parseInt(req.userId)) {
                return next(
                    new AppError(
                        `You are not allowed to access this resource`,
                        403
                    )
                );
            }

            let compressed;
            try {
                compressed = await compressImage(image.data, image.mimetype, {
                    maxWidth: 500,
                    maxHeight: 500,
                    quality: 75,
                });
            } catch {
                return next(new AppError("Invalid or unsupported image file", 400));
            }
            const imagePath = `user_${id}/profilePic_${Date.now()}`
            const { uploadStatus } = await imageUpload(
                { data: compressed.data },
                imagePath,
                compressed.mimetype
            );
            if (uploadStatus === "Success") {
                const updationData = {};
                updationData.image = imagePath;
                database
                    .update(tables.USER_TABLE, updationData, { id })
                    .then((response) => { })
                    .catch((err) => {
                        return next(new AppError(err));
                    });

                return res.status(200).json({
                    status: "success",
                    data: {
                        image: updationData.image
                    }
                });
            } else {
                return res.status(500).json({
                    status: "Failed!! Please try again",
                });
            }
        } catch (err) {
            return next(new AppError(err));
        }
    }
);

router.get("/:id/listings", optionalAuthentication, async function (req, res, next) {
    const userId = parseInt(req.params.id)
    try {
        const response = await database.get(tables.USER_TABLE, { id: userId });
        if (!response.rows || response.rows.length === 0) {
            return next(new AppError(`User with id ${userId} does not exist`, 404));
        }

        const listings = await getUserListings(req, userId);
        if (listings) {
            listings.forEach(listing => delete listing.viewCount);
            return res.status(200).json({
                status: "success",
                data: listings,
            });
        }
        return res.status(200).json({
            status: "success",
            data: [],
        });
    } catch (err) {
        return next(new AppError(err));
    }
});

router.post("/:id/refresh", async function (req, res, next) {
    const userId = req.params.id;
    const sourceAddress = req.headers["x-forwarded-for"]
        ? req.headers["x-forwarded-for"].split(",").shift()
        : req.socket.remoteAddress;

    if (isNaN(Number(userId)) || Number(userId) <= 0) {
        next(new AppError(`Invalid UserId ${userId}`, 404));
        return;
    }

    try {
        const refreshToken = req.body.refreshToken;
        if (!refreshToken) {
            return next(new AppError(`Refresh token not present`, 400));
        }

        const decodedToken = tokenUtil.verify(
            refreshToken,
            process.env.REFRESH_PUBLIC,
            next
        );
        if (decodedToken.userId !== parseInt(userId)) {
            return next(new AppError(`Invalid refresh token`, 403));
        }

        const response = await database.get(tables.REFRESH_TOKENS_TABLE, {
            refreshToken,
        });
        const data = response.rows;
        if (data && data.length === 0) {
            return next(new AppError(`Invalid refresh token`, 400));
        }

        if (data[0].userId !== parseInt(userId)) {
            return next(new AppError(`Invalid refresh token`, 400));
        }
        const newTokens = tokenUtil.generator({
            userId: decodedToken.userId,
            roleId: decodedToken.roleId,
        });
        const insertionData = {
            userId,
            sourceAddress,
            refreshToken: newTokens.refreshToken,
        };
        await database.deleteData(tables.REFRESH_TOKENS_TABLE, {
            id: data[0].id,
        });
        await database.create(tables.REFRESH_TOKENS_TABLE, insertionData);

        return res.status(200).json({
            status: "success",
            data: {
                accessToken: newTokens.accessToken,
                refreshToken: newTokens.refreshToken,
            },
        });
    } catch (error) {
        if (error.name === "TokenExpiredError") {
            await database.deleteData(tables.REFRESH_TOKENS_TABLE, {
                refreshToken: req.body.refreshToken,
            });
            return next(new AppError(`Unauthorized! Refresh Token was expired!`, 401));
        }
        return next(new AppError(error));
    }
});

router.post("/forgotPassword", async function (req, res, next) {
    const username = req.body.username;
    const language = req.body.language || "de";

    if (!username) {
        return next(new AppError(`Username not present`, 400));
    }

    if (language !== "en" && language !== "de") {
        return next(new AppError(`Incorrect language given`, 400));
    }

    try {
        let response = await database.get(tables.USER_TABLE, {
            username: req.body.username,
            email: req.body.username
        }, null, null, null, null, null, null, "OR");

        const data = response.rows;
        if (data && data.length === 0) {
            return next(
                new AppError(`Username ${username} does not exist`, 404)
            );
        }
        const user = data[0];

        response = await database.deleteData(
            tables.FORGOT_PASSWORD_TOKENS_TABLE,
            { userId: user.id }
        );

        const now = new Date();
        now.setMinutes(now.getMinutes() + 30);
        const token = crypto.randomBytes(32).toString("hex");
        const tokenData = {
            userId: user.id,
            token,
            expiresAt: getDateInFormate(now),
        };
        response = await database.create(
            tables.FORGOT_PASSWORD_TOKENS_TABLE,
            tokenData
        );

        const resetPasswordEmail = require(`../emailTemplates/${language}/resetPasswordEmail`);
        const { subject, body } = resetPasswordEmail(
            user.firstname,
            user.lastname,
            token,
            user.id
        );
        await sendMail(user.email, subject, null, body);
        return res.status(200).json({
            status: "success",
        });
    } catch (err) {
        return next(new AppError(err));
    }
});

router.post("/resetPassword", async function (req, res, next) {
    const userId = req.body.userId;
    const language = req.body.language || "de";
    const token = req.body.token;
    const password = req.body.password;

    if (!userId) {
        return next(new AppError(`Username not present`, 400));
    }

    if (!token) {
        return next(new AppError(`Token not present`, 400));
    }

    if (!password) {
        return next(new AppError(`Password not present`, 400));
    }

    if (language !== "en" && language !== "de") {
        return next(new AppError(`Incorrect language given`, 400));
    }

    try {
        let response = await database.get(tables.USER_TABLE, { id: userId });
        let data = response.rows;
        if (data && data.length === 0) {
            return next(new AppError(`UserId ${userId} does not exist`, 400));
        }
        const user = data[0];

        const passwordCheck = await bcrypt.compare(
            password,
            user.password
        );
        if (passwordCheck) {
            return next(new AppError(`New password should not be same as the old password`, 400, errorCodes.NEW_OLD_PASSWORD_DIFFERENT));
        }
        response = await database.get(tables.FORGOT_PASSWORD_TOKENS_TABLE, {
            userId,
            token,
        });
        data = response.rows;
        if (data && data.length === 0) {
            return next(new AppError(`Invalid token sent`, 400));
        }
        const tokenData = data[0];
        await database.deleteData(tables.FORGOT_PASSWORD_TOKENS_TABLE, {
            userId,
            token,
        });
        if (tokenData.expiresAt < new Date().toLocaleString()) {
            return next(new AppError(`Token Expired`, 400));
        }

        const hashedPassword = await bcrypt.hash(
            password,
            Number(process.env.SALT)
        );
        await database.update(
            tables.USER_TABLE,
            { password: hashedPassword },
            { id: userId }
        );

        const passwordResetDone = require(`../emailTemplates/${language}/passwordResetDone`);
        const { subject, body } = passwordResetDone(
            user.firstname,
            user.lastname
        );
        await sendMail(user.email, subject, null, body);
        return res.status(200).json({
            status: "success",
        });
    } catch (err) {
        return next(new AppError(err));
    }
});

router.post("/sendVerificationEmail", async function (req, res, next) {
    const email = req.body.email;
    const language = req.body.language || "de";

    if (!email) {
        return next(new AppError(`Email not present`, 400));
    }

    if (language !== "en" && language !== "de") {
        return next(new AppError(`Incorrect language given`, 400));
    }

    try {
        const response = await database.get(tables.USER_TABLE, { email });
        const data = response.rows;
        if (data && data.length === 0) {
            return next(new AppError(`Email ${email} does not exist`, 400));
        }
        const user = data[0];
        if (user.emailVerified) {
            return next(new AppError(`Email already verified`, 400));
        }

        await database.deleteData(tables.VERIFICATION_TOKENS_TABLE, {
            userId: user.id,
        });

        const now = new Date();
        now.setHours(now.getHours() + 24);
        const token = crypto.randomBytes(32).toString("hex");
        const tokenData = {
            userId: user.id,
            token,
            expiresAt: getDateInFormate(now),
        };
        await database.create(tables.VERIFICATION_TOKENS_TABLE, tokenData);
        const verifyEmail = require(`../emailTemplates/${language}/verifyEmail`);
        const { subject, body } = verifyEmail(
            user.firstname,
            user.lastname,
            token,
            user.id,
            language
        );
        await sendMail(user.email, subject, null, body);
        return res.status(200).json({
            status: "success",
        });
    } catch (err) {
        return next(new AppError(err));
    }
});

router.post("/verifyEmail", async function (req, res, next) {
    const userId = req.body.userId;
    const language = req.body.language || "de";
    const token = req.body.token;

    if (!userId) {
        return next(new AppError(`Username not present`, 400));
    }

    if (!token) {
        return next(new AppError(`Token not present`, 400));
    }

    if (language !== "en" && language !== "de") {
        return next(new AppError(`Incorrect language given`, 400));
    }

    try {
        let response = await database.get(tables.USER_TABLE, { id: userId });
        let data = response.rows;
        if (data && data.length === 0) {
            return next(new AppError(`UserId ${userId} does not exist`, 400));
        }
        const user = data[0];
        if (user.emailVerified) {
            return res.status(200).json({
                status: "success",
                message: "Email has already been vefified!!",
            });
        }

        response = await database.get(tables.VERIFICATION_TOKENS_TABLE, {
            userId,
            token,
        });
        data = response.rows;
        if (data && data.length === 0) {
            return next(new AppError(`Invalid data sent`, 400));
        }
        const tokenData = data[0];
        await database.deleteData(tables.VERIFICATION_TOKENS_TABLE, {
            userId,
            token,
        });
        if (tokenData.expiresAt < new Date().toLocaleString()) {
            return next(
                new AppError(`Token Expired, send verification mail again`, 400)
            );
        }

        await database.update(
            tables.USER_TABLE,
            { emailVerified: true },
            { id: userId }
        );

        const verificationDone = require(`../emailTemplates/${language}/verificationDone`);
        const { subject, body } = verificationDone(
            user.firstname,
            user.lastname
        );
        await sendMail(user.email, subject, null, body);
        return res.status(200).json({
            status: "success",
            message: "The Email Verification was successfull!",
        });
    } catch (err) {
        return next(new AppError(err));
    }
});

router.post("/:id/logout", authentication, async function (req, res, next) {
    const userId = parseInt(req.params.id);

    if (userId !== parseInt(req.userId)) {
        return next(
            new AppError(`You are not allowed to access this resource`, 403)
        );
    }
    if (!req.body.refreshToken) {
        return next(new AppError(`Refresh Token not sent`, 403));
    }
    database
        .get(tables.REFRESH_TOKENS_TABLE, {
            refreshToken: req.body.refreshToken,
        })
        .then(async (response) => {
            const data = response.rows;
            if (!data || data.length === 0) {
                return next(
                    new AppError(
                        `User with id ${req.body.refreshToken} does not exist`,
                        404
                    )
                );
            }
            await database.deleteData(tables.REFRESH_TOKENS_TABLE, {
                userId,
                refreshToken: req.body.refreshToken,
            });
            res.status(200).json({
                status: "success",
            });
        })
        .catch((err) => {
            return next(new AppError(err));
        });
});

router.get("/", authentication, async function (req, res, next) {
    const params = req.query;
    const columsToQuery = [
        "id",
        "username",
        "socialMedia",
        "email",
        "website",
        "image",
        "firstname",
        "description",
        "lastname",
        "description",
        "roleId",
    ];
    const filter = {}
    if (params.ids) {
        const ids = params.ids.split(",").map((id) => parseInt(id))
        if (ids && ids.length > 10) {
            throw new AppError("You can only fetch upto 10 users");
        }
        filter.id = ids;
    }
    if (params.username) {
        filter.username = params.username;
    }
    if (!filter) {
        throw new new AppError("You need to send some params to filter")
    }
    database
        .get(tables.USER_TABLE, filter, columsToQuery)
        .then((response) => {
            const data = response.rows.map(user => {
                // Hide personal details for users other than the one authenticated
                if (req.userId !== user.id) {
                    user.email = "***@***.**";
                    user.socialMedia = "Hidden";
                    user.website = "Hidden";
                    user.description = "Hidden";
                    user.firstname = "Hidden";
                    user.lastname = "Hidden";
                }
                return user;
            });
            res.status(200).json({
                status: "success",
                data
            });
        })
        .catch((err) => {
            return next(new AppError(err));
        });
});

router.post(
    "/:id/loginDevices",
    authentication,
    async function (req, res, next) {
        const userId = parseInt(req.params.id);
        const refreshToken = req.body.refreshToken;
        if (userId !== req.userId) {
            return next(
                new AppError("You are not allowed to access this resource", 401)
            );
        }
        database
            .callQuery(
                `select id, userId, sourceAddress, browser, device from refreshtokens where userId = ? and refreshToken NOT IN (?); `,
                [userId, refreshToken]
            )
            .then((response) => {
                const data = response.rows;
                res.status(200).json({
                    status: "success",
                    data,
                });
            })
            .catch((err) => {
                return next(new AppError(err));
            });
    }
);

router.delete(
    "/:id/loginDevices",
    authentication,
    async function (req, res, next) {
        const userId = parseInt(req.params.id);
        const id = req.query.id;
        if (userId !== req.userId) {
            return next(
                new AppError("You are not allowed to access this resource", 401)
            );
        }
        if (!id) {
            database
                .deleteData(tables.REFRESH_TOKENS_TABLE, { userId })
                .then(() => {
                    res.status(200).json({
                        status: "success",
                    });
                })
                .catch((err) => {
                    return next(new AppError(err));
                });
        } else {
            database
                .deleteData(tables.REFRESH_TOKENS_TABLE, { userId, id })
                .then(() => {
                    res.status(200).json({
                        status: "success",
                    });
                })
                .catch((err) => {
                    return next(new AppError(err));
                });
        }
    }
);

router.post("/:id/storeFirebaseUserToken", authentication, async function (req, res, next) {
    try {
        const firebaseToken = req.body.firebaseToken
        const userId = parseInt(req.params.id);
        const sourceAddress = req.headers["x-forwarded-for"]
            ? req.headers["x-forwarded-for"].split(",").shift()
            : req.socket.remoteAddress;

        if (userId !== parseInt(req.userId)) {
            return next(
                new AppError(`You are not allowed to access this resource`, 403)
            );
        }
        if (!firebaseToken) {
            return next(new AppError(`Token not present`, 400));
        }
        let response = await database.get(tables.USER_TABLE, { id: userId });
        let data = response.rows;
        if (data && data.length === 0) {
            return next(new AppError(`UserId ${userId} does not exist`, 400));
        }
        response = await database.get(tables.FIREBASE_TOKEN, { deviceAddress: sourceAddress, userId });
        data = response.rows;
        if (data && data.length === 0) {
            const insertionData = {}
            insertionData.userId = userId
            insertionData.firebaseToken = firebaseToken
            insertionData.createdAt = getDateInFormate(new Date());
            insertionData.deviceAddress = sourceAddress
            await database.create(
                tables.FIREBASE_TOKEN,
                insertionData
            );
        } else {
            const updationData = data[0]
            updationData.firebaseToken = firebaseToken
            updationData.createdAt = getDateInFormate(new Date());
            await database.update(
                tables.FIREBASE_TOKEN,
                updationData,
                { userId }
            );
        }
        res.status(200).json({
            status: "success",
        });

    } catch (e) {
        next(new AppError("Error occured while storing the firbase token", e))
    }
})

module.exports = router;
